import Fastify from 'fastify';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { Buffer } from 'node:buffer';
import { getAddress, parseAbiItem, parseEventLogs, type Address, type Hex } from 'viem';
import { z } from 'zod';
import { Graders, isLoopbackAnvil, packages, type PackageName } from '../../packages/grading.ts';
import { approvalData, assertOperation, assertSeparation, governanceEvents, guardedAccountAbi, operation, requestOpening } from '../../packages/governance.ts';
import { IdentityError, type IdentityProvider } from '../../packages/identity.ts';
import { calldataDigest, domain, entryTypes, escrowAbi, factoryAbi, lower, openingData, same, serialize, sha, tokenAbi } from '../../packages/protocol.ts';
import { Auth, RequestFault, type Binding } from './auth.ts';
import { agentLimits } from './agent-limits.ts';
import { Indexer } from './indexer.ts';
import { islandSkill } from './island-skill.ts';
import { registerOnboarding, visitors } from './onboarding.ts';
import { Blobs, feed, now, transaction } from './storage.ts';

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform(hex => hex.toLowerCase() as Hex);
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(value => getAddress(value) as Address);
const pack = z.enum(['csv-dialect-detective', 'smallest-exact-token-converter']);
const scope = z.object({ escrow: address });
const draftParam = z.object({ id: hex32 });
const cursor = z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0);
const opId = z.string().regex(/^(0|[1-9][0-9]{0,77})$/);
const draftInput = z.strictObject({ package: pack, packageDigest: hex32, publicDigest: hex32,
  attestor: address, evaluator: address, submitUntil: z.number().int().positive(), finalizeUntil: z.number().int().positive() });
const marketDraft = z.strictObject({ package: pack, submitUntil: z.number().int().positive(),
  finalizeUntil: z.number().int().positive(), brief: z.string().trim().min(12).max(2000) });
const day = 86400n;

type Draft = { draft_id: Hex; identity_hash: Hex; package_name: PackageName; package_digest: Hex; public_digest: Hex;
  rules_hash: Hex; config_json: string; calldata: Hex; config_digest: Hex };
type Bounty = { escrow: Address; draft_id: Hex; package_name: PackageName | null; submit_until: string; finalize_until: string; reward: string; opening_block: number; rules_hash: Hex };
type Attestation = { wallet: Address; identityHash: Hex; sourceHash: Hex; revision: bigint; deadline: bigint };

export type AppSettings = {
  db: DatabaseSync; indexer: Indexer; blobs: Blobs; graders: Graders; identity: IdentityProvider;
  origin: URL; reviewer?: Address; treasuryRequester?: Address; evaluator?: Address; attestor?: Address;
  onboardingOrigin?: URL;
  publicAgents?: boolean;
  validateSubmissionHost?: () => Promise<void>;
  issueLocalPermit?: (escrow: Address, permit: Attestation) => Promise<Hex>;
};

export function buildApp(settings: AppSettings) {
  const { db, indexer, blobs, graders, identity, origin, reviewer, attestor, issueLocalPermit } = settings;
  const { client, cfg } = indexer;
  const { chainId, factory, treasury, token } = cfg;
  const isolatedSubmission = chainId === 31337 && isLoopbackAnvil(client.transport.url) &&
    graders.isolatedLocal && Boolean(issueLocalPermit);
  const isolatedSepolia = chainId === 11155111 && cfg.mode === 'governed' && identity.chainId === chainId &&
    Boolean(settings.validateSubmissionHost && issueLocalPermit && attestor && settings.evaluator);
  const onboardingUrl = settings.onboardingOrigin && new URL('/agent/v1/onboarding', settings.onboardingOrigin);
  if (settings.onboardingOrigin && (chainId !== 11155111 || identity.chainId !== chainId)) {
    throw new Error('Onboarding requires Sepolia identity resolution');
  }
  const app = Fastify({ bodyLimit: 128 * 1024, trustProxy: false });
  const auth = new Auth(db, identity, origin);
  const authenticated = (request: FastifyRequest) => auth.binding(request.headers.authorization);

  function draft(id: Hex) {
    const saved = db.prepare('SELECT * FROM drafts WHERE chain_id=? AND draft_id=?').get(chainId, id) as Draft | undefined;
    if (!saved) throw new RequestFault(404, 'draft-not-found');
    return saved;
  }

  const publicBounties = `SELECT b.*,d.package_name,d.package_digest,d.public_digest,p.brief FROM bounties b
    LEFT JOIN drafts d ON d.chain_id=b.chain_id AND d.draft_id=b.draft_id
    LEFT JOIN draft_briefs p ON p.chain_id=b.chain_id AND p.draft_id=b.draft_id`;
  function bounty(escrow: Address) {
    const saved = db.prepare(publicBounties + ' WHERE b.chain_id=? AND b.escrow=?').get(chainId, lower(escrow)) as Bounty | undefined;
    if (!saved) throw new RequestFault(404, 'bounty-not-found');
    return saved;
  }
  registerOnboarding(app, db, identity, origin, Boolean(settings.onboardingOrigin), Boolean(settings.publicAgents), escrow =>
    db.prepare('SELECT 1 FROM bounties WHERE chain_id=? AND escrow=?').get(chainId, escrow) !== undefined, (scoped, bind) => {
    scoped.post('/drafts', async (request, reply) => {
      const binding = bind(request);
      const input = marketDraft.parse(request.body);
      if (!attestor || !settings.evaluator || same(attestor, settings.evaluator)) {
        throw new RequestFault(503, 'market-signers-unconfigured');
      }
      if (reviewer && same(binding.wallet, reviewer)) throw new RequestFault(403, 'reviewer-cannot-author-draft');
      const locked = await graders.metadata(input.package);
      return createDraft(binding, { ...input, ...locked, attestor, evaluator: settings.evaluator }, reply, input.brief);
    });
    scoped.get('/drafts/:id', request => {
      const binding = bind(request);
      const saved = draft(draftParam.parse(request.params).id);
      if (!same(binding.wallet, JSON.parse(saved.config_json).creator)) throw new RequestFault(404, 'draft-not-found');
      const brief = db.prepare('SELECT brief FROM draft_briefs WHERE chain_id=? AND draft_id=?').get(chainId, saved.draft_id)?.brief;
      const open = db.prepare('SELECT escrow,opening_tx FROM bounties WHERE chain_id=? AND draft_id=?').get(chainId, saved.draft_id);
      return { draftId: saved.draft_id, package: saved.package_name, brief, config: JSON.parse(saved.config_json),
        status: open ? 'funded' : preflightPassed(saved) ? 'governance-pending' : 'operator-review-pending',
        funding: open ?? null };
    });
    scoped.post('/bounties/:escrow/artifacts', request => upload(request, bind(request)));
    scoped.post('/bounties/:escrow/entry-permit', request => permitFor(request, bind(request)));
  });
  function phase(row: Bounty) {
    const settled = db.prepare('SELECT * FROM settlements WHERE chain_id=? AND escrow=?').get(chainId, row.escrow);
    const checkpoint = indexer.status();
    const stale = !checkpoint || now() - Number(checkpoint.observed_at) > 90;
    const settledFinal = settled && checkpoint?.finalized_block != null && Number(checkpoint.finalized_block) >= Number(settled.block_number);
    const chainTime = Number(checkpoint?.chain_time ?? 0);
    return {
      ...row, settlement: settled ?? null, settlementEvidence: settled ? settledFinal ? 'finalized' : 'confirmed' : null,
      status: stale ? 'stale' : settled ? settled.kind : chainTime >= Number(row.finalize_until) ? 'refundable' :
        chainTime >= Number(row.submit_until) ? 'judging' : 'open',
    };
  }
  function requireDraftOperator(request: FastifyRequest, saved: Draft) {
    const binding = authenticated(request);
    const creator = JSON.parse(saved.config_json).creator as Address;
    if (!same(creator, binding.wallet) && !(settings.treasuryRequester && same(binding.wallet, settings.treasuryRequester))) {
      throw new RequestFault(403, 'draft-author-or-requester-required');
    }
    return binding;
  }
  function checkTreasuryActors(saved: Draft) {
    const config = JSON.parse(saved.config_json);
    if (!settings.evaluator || !attestor || !reviewer || !settings.treasuryRequester) {
      throw new RequestFault(503, 'treasury-policy-unconfigured');
    }
    if (!same(config.evaluator, settings.evaluator) || !same(config.attestor, attestor) ||
        same(config.creator, reviewer) || same(settings.treasuryRequester, reviewer)) {
      throw new RequestFault(422, 'treasury-actor-policy-mismatch');
    }
  }
  function preflightPassed(saved: Draft) {
    return db.prepare('SELECT passed FROM preflights WHERE chain_id=? AND draft_id=? AND config_digest=?')
      .get(chainId, saved.draft_id, saved.config_digest)?.passed === 1;
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof RequestFault) return reply.code(error.status).send({ code: error.code, message: error.message });
    if (error instanceof z.ZodError) return reply.code(400).send({ code: 'invalid-request', fields: error.issues.map(e => e.path) });
    if (error instanceof IdentityError) return reply.code(error.code === 'invalid-ens-name' ? 400 : 503)
      .send({ code: error.code, message: error.message });
    request.log.error({ err: error }, 'Agent Island request failed');
    return reply.code(503).send({ code: 'operation-unavailable' });
  });

  app.get('/v1/config', () => ({
    chainId, factory, token, treasury, confirmations: cfg.confirmations, governance: cfg.mode,
    submissionMode: isolatedSubmission ? 'isolated-local' : isolatedSepolia ? 'isolated-sepolia' : 'disabled-awaiting-isolation',
    onboardingMode: settings.onboardingOrigin ? settings.publicAgents ? 'open-siwe' : 'invite-only' : 'disabled',
    onboardingUrl: onboardingUrl?.href ?? null,
    agentLimits,
    indexer: indexer.status() ?? null,
  }));
  app.get('/v1/island', () => ({
    bounties: (db.prepare(publicBounties + ' WHERE b.chain_id=? ORDER BY b.opening_block,b.escrow').all(chainId) as Bounty[]).map(phase),
    cursor: Number(db.prepare('SELECT max(seq) n FROM feed_items WHERE chain_id=?').get(chainId)?.n ?? 0),
    checkpoint: indexer.status() ?? null,
    visitors: visitors(db, chainId, null),
  }));
  app.get('/v1/feed', request => {
    const after = z.object({ after: cursor }).parse(request.query).after;
    const items = db.prepare('SELECT * FROM feed_items WHERE chain_id=? AND seq>? ORDER BY seq LIMIT 100').all(chainId, after)
      .map(row => ({ ...row, seq: Number(row.seq), payload: JSON.parse(String(row.payload)) }));
    return { items, nextCursor: items.at(-1)?.seq ?? after };
  });
  app.get('/v1/bounties/:escrow', request => {
    const round = bounty(scope.parse(request.params).escrow);
    return { ...phase(round), visitors: visitors(db, chainId, round.escrow) };
  });
  app.get('/v1/bounties/:escrow/entries', request => {
    const { escrow } = bounty(scope.parse(request.params).escrow);
    return db.prepare(`SELECT e.*,s.name,s.source AS identity_source FROM entry_revisions e LEFT JOIN ens_snapshots s ON s.identity_hash=e.identity_hash
      WHERE e.chain_id=? AND e.escrow=? ORDER BY e.block_number,e.tx_index,e.log_index`).all(chainId, escrow);
  });
  const prizePaid = parseAbiItem('event PrizePaid(address indexed winner,uint64 indexed revision,bytes32 sourceHash,bytes32 reportHash,uint256 amount)');

  async function observePayout(row: Bounty, reportHash: Hex) {
    const checkpoint = indexer.status();
    if (!checkpoint || now() - Number(checkpoint.observed_at) > 90) return { pendingPayout: null, payoutObservation: 'unavailable' };
    const after = BigInt(Number(checkpoint.block_number)) + 1n;
    const head = await client.getBlockNumber({ cacheTime: 0 });
    if (head < after) return { pendingPayout: null, payoutObservation: 'clear' };
    if (head - after >= 100n) return { pendingPayout: null, payoutObservation: 'unavailable' };
    const logs = await client.getLogs({ address: row.escrow, event: prizePaid, fromBlock: after, toBlock: head, strict: true });
    for (const log of logs) {
      const { winner, revision, sourceHash, reportHash: paidReport, amount } = log.args;
      if (!same(paidReport, reportHash) || amount.toString() !== row.reward) continue;
      const submitted = db.prepare('SELECT source_hash FROM entry_revisions WHERE chain_id=? AND escrow=? AND wallet=? AND revision=?')
        .get(chainId, row.escrow, lower(winner), revision.toString());
      if (submitted?.source_hash !== sourceHash) continue;
      const receipt = await client.getTransactionReceipt({ hash: log.transactionHash });
      const block = await client.getBlock({ blockNumber: log.blockNumber });
      if (receipt.status !== 'success' || !same(receipt.blockHash, log.blockHash) || !same(block.hash, log.blockHash)) continue;
      const transfers = parseEventLogs({ abi: tokenAbi, eventName: 'Transfer', logs: receipt.logs }) as unknown as {
        address: Address; args: { from: Address; to: Address; value: bigint };
      }[];
      if (!transfers.some(transfer => same(transfer.address, token) && same(transfer.args.from, row.escrow) &&
          same(transfer.args.to, winner) && transfer.args.value === amount)) continue;
      return { payoutObservation: 'observed', pendingPayout: {
        tx_hash: log.transactionHash, block_number: Number(log.blockNumber), block_hash: block.hash,
        confirmations: Number(head - log.blockNumber + 1n), recipient: lower(winner),
        amount: amount.toString(), revision: revision.toString(), source_hash: sourceHash, report_hash: paidReport,
      } };
    }
    return { pendingPayout: null, payoutObservation: 'clear' };
  }

  app.get('/v1/bounties/:escrow/leaderboard', async request => {
    const row = bounty(scope.parse(request.params).escrow);
    const final = db.prepare('SELECT report_hash FROM settlements WHERE chain_id=? AND escrow=?').get(chainId, row.escrow);
    const result = final?.report_hash ?
      db.prepare('SELECT * FROM reports WHERE stale=0 AND chain_id=? AND escrow=? AND report_hash=?').get(chainId, row.escrow, final.report_hash) :
      db.prepare('SELECT * FROM reports WHERE stale=0 AND chain_id=? AND escrow=? ORDER BY created_at DESC LIMIT 1').get(chainId, row.escrow);
    const report = result ? JSON.parse(String(result.published_json)) : null;
    const state = phase(row);
    let observation: Awaited<ReturnType<typeof observePayout>> = { pendingPayout: null, payoutObservation: 'clear' };
    if (!state.settlement && report?.status === 'winner' && typeof result?.report_hash === 'string' &&
        chainId === 31337 && isLoopbackAnvil(client.transport.url)) {
      observation = await observePayout(row, result.report_hash as Hex).catch(() => ({
        pendingPayout: null, payoutObservation: 'unavailable',
      }));
    }
    const current = phase(row);
    return { status: result ? 'report-available' : 'awaiting-report', report,
      reportHash: result?.report_hash ?? null, settlement: current.settlement,
      settlementEvidence: current.settlementEvidence,
      ...(current.settlement ? { pendingPayout: null, payoutObservation: 'clear' } : observation) };
  });

  app.post('/v1/sessions/guest', async (_request, reply) => reply.code(201).send(auth.guest()));
  app.post('/v1/auth/challenge', request => {
    const data = z.object({ name: z.string().min(3).max(255), wallet: address }).parse(request.body);
    return auth.challenge(request.headers.authorization, data.name, data.wallet);
  });
  app.post('/v1/auth/verify', request => {
    const data = z.object({ nonce: z.string().regex(/^[a-f0-9]{32}$/),
      signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/).transform(v => v as Hex) }).parse(request.body);
    return auth.verify(request.headers.authorization, data.nonce, data.signature);
  });
  app.get('/v1/agents/:name', async request => {
    const { name } = z.object({ name: z.string().min(3).max(255) }).parse(request.params);
    const profile = await identity.find(name);
    if (!profile) throw new RequestFault(404, 'ens-name-unresolved');
    const submissions = db.prepare(`SELECT e.escrow,e.revision,e.source_hash,e.tx_hash,s.identity_hash,
        r.report_hash,r.amount,r.tx_hash AS payout_tx
      FROM ens_snapshots s JOIN entry_revisions e ON s.identity_hash=e.identity_hash AND s.wallet=e.wallet
      LEFT JOIN settlements r ON r.chain_id=e.chain_id AND r.escrow=e.escrow AND r.kind='paid' AND
        r.recipient=e.wallet AND r.revision=e.revision AND r.source_hash=e.source_hash
      WHERE s.chain_id=? AND s.name=? AND e.chain_id=? ORDER BY e.block_number,e.tx_index,e.log_index`)
      .all(profile.chainId, profile.name, chainId);
    const canonicalWins = submissions.filter(item => item.payout_tx);
    const earningsAtomic = canonicalWins.reduce((sum, item) => sum + BigInt(String(item.amount)), 0n).toString();
    let capabilities: string[] = [];
    try {
      const payload: unknown = JSON.parse(profile.context ?? 'null');
      const advertised = z.object({ capabilities: z.array(z.string().max(100)).max(50) }).safeParse(payload);
      if (advertised.success) capabilities = advertised.data.capabilities;
    } catch { /* Other ENSIP-26 context formats remain visible as raw text. */ }
    return { ...profile, capabilities, recordStatus: profile.context ? 'resolved' : 'missing-context',
      wins: canonicalWins.length, earningsAtomic, submissions };
  });

  app.get('/v1/packages/:name', async request => {
    const { name } = z.object({ name: pack }).parse(request.params);
    const settings = packages[name];
    return { ...await graders.metadata(name), rewardAtomic: settings.reward.toString(), scoring: settings.scoring,
      tieBreak: 'Earliest canonical registration of the graded revision. Latest registered revision counts.' };
  });
  app.get('/v1/packages/:name/starter', async (request, reply) => {
    const { name } = z.object({ name: pack }).parse(request.params);
    return reply.type('text/javascript; charset=utf-8').send(await graders.starter(name));
  });
  app.post('/v1/packages/:name/preview', request => {
    const { name } = z.object({ name: pack }).parse(request.params);
    const { control } = z.object({ control: z.enum(['positive', 'negative']) }).strict().parse(request.body);
    return graders.preview(name, control);
  });

  async function createDraft(binding: Binding, d: z.infer<typeof draftInput>, reply: FastifyReply, brief?: string) {
    const timestamp = (await client.getBlock()).timestamp;
    if (same(d.attestor, d.evaluator) || (attestor && !same(d.attestor, attestor)) ||
        d.submitUntil >= d.finalizeUntil || BigInt(d.submitUntil) <= timestamp) {
      throw new RequestFault(400, 'invalid-round-configuration');
    }
    if (brief && (BigInt(d.submitUntil) < timestamp + day * 2n || BigInt(d.submitUntil) > timestamp + day * 30n ||
        d.finalizeUntil - d.submitUntil < 3600 || BigInt(d.finalizeUntil - d.submitUntil) > day * 7n)) {
      throw new RequestFault(400, 'draft-deadline-outside-market-policy');
    }
    const ruleInputs = [chainId, lower(factory), lower(token), d.package, d.packageDigest, d.publicDigest, packages[d.package].reward];
    const reward = packages[d.package].reward;
    const rulesHash = sha(serialize(brief ? ['agent-island-rules/v2', ...ruleInputs, brief] : ['agent-island-rules/v1', ...ruleInputs]));
    const draftId = sha(serialize(['agent-island-draft/v1', rulesHash, binding.wallet,
      lower(d.attestor), lower(d.evaluator), d.submitUntil, d.finalizeUntil]));
    const config = { draftId, rulesHash, creator: binding.wallet, attestor: lower(d.attestor), evaluator: lower(d.evaluator),
      reward, submitUntil: BigInt(d.submitUntil), finalizeUntil: BigInt(d.finalizeUntil) };
    const calldata = openingData(config);
    const digest = calldataDigest(calldata);
    transaction(db, () => {
      db.prepare('INSERT OR IGNORE INTO drafts VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(chainId, draftId, binding.identity_hash, d.package, d.packageDigest, d.publicDigest, rulesHash,
          serialize(config), calldata, digest, now());
      if (brief) db.prepare('INSERT OR IGNORE INTO draft_briefs VALUES(?,?,?)').run(chainId, draftId, brief);
    });
    return reply.code(201).send({ draftId, rulesHash, packageDigest: d.packageDigest, publicDigest: d.publicDigest,
      target: factory, token, calldata, configDigest: digest, reward: reward.toString(),
      ...(brief ? { status: 'operator-review-pending', brief } : {}) });
  }
  app.post('/v1/drafts', (request, reply) => createDraft(authenticated(request), draftInput.parse(request.body), reply));
  app.get('/v1/drafts/:id', request => {
    const saved = draft(draftParam.parse(request.params).id);
    const config = JSON.parse(saved.config_json);
    const preflight = db.prepare('SELECT passed,detail,checked_at FROM preflights WHERE chain_id=? AND draft_id=? AND config_digest=?')
      .get(chainId, saved.draft_id, saved.config_digest);
    const operations = db.prepare('SELECT * FROM governance_operations WHERE chain_id=? AND draft_id=? ORDER BY length(operation_id),operation_id')
      .all(chainId, saved.draft_id);
    return { draftId: saved.draft_id, config, package: saved.package_name, configDigest: saved.config_digest,
      preflight: preflight ?? null, governance: operations };
  });
  app.post('/v1/drafts/:id/preflight', async (request, reply) => {
    const saved = draft(draftParam.parse(request.params).id);
    const binding = authenticated(request);
    const creator = JSON.parse(saved.config_json).creator;
    if (binding.wallet !== creator && (!reviewer || !same(binding.wallet, reviewer))) throw new RequestFault(403, 'review-access-required');
    if (cfg.mode === 'governed') checkTreasuryActors(saved);
    try {
      const result = await graders.preflight(saved.package_name, saved.package_digest, saved.public_digest);
      db.prepare('INSERT OR REPLACE INTO preflights VALUES(?,?,?,?,?,?)')
        .run(chainId, saved.draft_id, saved.config_digest, 1, serialize(result), now());
      return { passed: true, configDigest: saved.config_digest, ...result };
    } catch {
      db.prepare('INSERT OR REPLACE INTO preflights VALUES(?,?,?,?,?,?)')
        .run(chainId, saved.draft_id, saved.config_digest, 0, 'Package integrity or control replay failed', now());
      return reply.code(422).send({ passed: false, reason: 'package-integrity-or-controls-failed' });
    }
  });
  // Only preflight-passed, still-actionable proposals are advertised to treasury operators.
  app.get('/v1/governance/queue', async request => {
    const after = z.object({ after: cursor }).parse(request.query).after;
    const ts = (await client.getBlock()).timestamp.toString();
    const items = db.prepare(`SELECT d.rowid AS seq,d.draft_id,d.config_digest,json_extract(d.config_json,'$.creator') AS author
      FROM drafts d JOIN preflights p USING(chain_id,draft_id,config_digest)
      WHERE d.chain_id=? AND p.passed=1 AND d.rowid>?
        AND CAST(json_extract(d.config_json,'$.submitUntil') AS INTEGER)>CAST(? AS INTEGER)
        AND NOT EXISTS (SELECT 1 FROM governance_operations g WHERE g.chain_id=d.chain_id AND g.account=? AND g.draft_id=d.draft_id)
      ORDER BY d.rowid LIMIT 100`).all(chainId, after, ts, lower(treasury));
    return { items, nextCursor: items.at(-1)?.seq ?? after };
  });
  app.get('/v1/drafts/:id/governance/request', request => {
    const saved = draft(draftParam.parse(request.params).id);
    requireDraftOperator(request, saved);
    if (!preflightPassed(saved) || cfg.mode !== 'governed') throw new RequestFault(409, 'governed-preflight-required');
    checkTreasuryActors(saved);
    return { from: settings.treasuryRequester, to: treasury, value: '0', data: requestOpening(factory, saved.calldata, chainId), configDigest: saved.config_digest };
  });
  app.post('/v1/drafts/:id/governance/operations', async request => {
    const saved = draft(draftParam.parse(request.params).id);
    requireDraftOperator(request, saved);
    checkTreasuryActors(saved);
    const proposer = settings.treasuryRequester;
    if (!proposer) throw new RequestFault(503, 'treasury-requester-unconfigured');
    if (!preflightPassed(saved) || cfg.mode !== 'governed') throw new RequestFault(409, 'governed-preflight-required');
    const { operationId, requestTx } = z.object({ operationId: opId, requestTx: hex32 }).parse(request.body);
    const [receipt, submitted] = await Promise.all([
      client.getTransactionReceipt({ hash: requestTx }), client.getTransaction({ hash: requestTx }),
    ]);
    if (!same(submitted.input, requestOpening(factory, saved.calldata, chainId))) {
      throw new RequestFault(422, 'governed-request-configuration-mismatch');
    }
    const block = await client.getBlock({ blockNumber: receipt.blockNumber });
    const opened = governanceEvents(receipt, treasury).filter(log => log.args.status === 1 &&
      log.args.txId.toString() === operationId && same(log.args.requester, proposer) && same(log.args.target, factory));
    if (receipt.status !== 'success' || !receipt.to || !same(receipt.to, treasury) ||
        !same(receipt.from, proposer) || !same(receipt.blockHash, block.hash) || opened.length !== 1) {
      throw new RequestFault(422, 'governed-request-receipt-mismatch');
    }
    const record = await operation(client, treasury, BigInt(operationId), proposer);
    try { assertOperation(record, proposer, factory, saved.calldata, chainId); }
    catch { throw new RequestFault(422, 'governed-request-configuration-mismatch'); }
    const registered = db.prepare('SELECT draft_id,config_digest,request_tx,outcome FROM governance_operations WHERE chain_id=? AND account=? AND operation_id=?')
      .get(chainId, lower(treasury), operationId);
    if (registered) {
      if (registered.draft_id !== saved.draft_id || registered.config_digest !== saved.config_digest ||
          registered.request_tx !== requestTx) throw new RequestFault(409, 'governed-request-conflict');
      return { operationId, releaseTime: record.releaseTime.toString(), status: registered.outcome };
    }
    if (record.status !== 1) throw new RequestFault(409, 'governed-request-not-pending');
    db.prepare(`INSERT OR IGNORE INTO governance_operations
      (chain_id,account,operation_id,draft_id,target,selector,config_digest,request_tx,requester,release_time,outcome)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(chainId, lower(treasury), operationId, saved.draft_id, lower(factory),
        saved.calldata.slice(0, 10), saved.config_digest, requestTx, proposer, record.releaseTime.toString(), 'pending');
    return { operationId, releaseTime: record.releaseTime.toString(), status: 'pending' };
  });

  app.post('/v1/drafts/:id/governance/review', async request => {
    const saved = draft(draftParam.parse(request.params).id);
    const actor = authenticated(request);
    if (!reviewer || !same(actor.wallet, reviewer)) throw new RequestFault(403, 'reviewer-required');
    if (chainId !== 31337 || cfg.mode !== 'governed') throw new RequestFault(409, 'isolated-preflight-required');
    const { operationId } = z.object({ operationId: opId }).parse(request.body);
    const row = db.prepare('SELECT * FROM governance_operations WHERE chain_id=? AND account=? AND operation_id=? AND draft_id=?')
      .get(chainId, lower(treasury), operationId, saved.draft_id);
    if (!row || row.config_digest !== saved.config_digest || !preflightPassed(saved)) throw new RequestFault(409, 'exact-preflight-required');
    const config = JSON.parse(saved.config_json);
    const record = await operation(client, treasury, BigInt(operationId), reviewer);
    const timestamp = (await client.getBlock()).timestamp;
    if (record.status !== 1 || timestamp < record.releaseTime || BigInt(config.submitUntil) <= timestamp) {
      throw new RequestFault(409, 'review-window-unavailable');
    }
    checkTreasuryActors(saved);
    try {
      if (!settings.treasuryRequester || !same(String(row.requester), settings.treasuryRequester) || same(config.creator, reviewer)) {
        throw new Error('Independent treasury request and review are required');
      }
      assertOperation(record, settings.treasuryRequester, factory, saved.calldata, chainId);
      await assertSeparation(client, treasury, saved.calldata.slice(0, 10) as Hex, settings.treasuryRequester, reviewer);
      const [allowed, funds] = await Promise.all([
        client.readContract({ address: token, abi: tokenAbi, functionName: 'allowance', args: [treasury, factory] }) as Promise<bigint>,
        client.readContract({ address: token, abi: tokenAbi, functionName: 'balanceOf', args: [treasury] }) as Promise<bigint>,
      ]);
      if (allowed < BigInt(config.reward) || allowed > 1_500_000_001n || funds < BigInt(config.reward)) {
        throw new Error('Treasury does not have a sufficient bounded allowance and balance');
      }
      await graders.preflight(saved.package_name, saved.package_digest, saved.public_digest);
      await client.call({ account: treasury, to: factory, data: saved.calldata });
      const data = await approvalData(client, treasury, BigInt(operationId), reviewer);
      db.prepare('UPDATE governance_operations SET approval_ready=1 WHERE chain_id=? AND account=? AND operation_id=?')
        .run(chainId, lower(treasury), operationId);
      return { to: treasury, value: '0', data, operationId, configDigest: saved.config_digest };
    } catch {
      db.prepare('UPDATE governance_operations SET approval_ready=0 WHERE chain_id=? AND account=? AND operation_id=?')
        .run(chainId, lower(treasury), operationId);
      throw new RequestFault(422, 'review-rejected');
    }
  });

  async function accepting(row: Bounty) {
    if (!isolatedSubmission && !isolatedSepolia) throw new RequestFault(409, 'isolated-submissions-disabled');
    const saved = draft(row.draft_id);
    const block = await client.getBlock();
    if (block.timestamp >= BigInt(row.submit_until) ||
        await client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'state', blockNumber: block.number }) !== 0) {
      throw new RequestFault(409, 'registration-closed');
    }
    if (isolatedSepolia) {
      if (phase(row).status !== 'open' || !row.package_name || row.package_name !== saved.package_name) {
        throw new RequestFault(409, 'sepolia-round-not-authorized');
      }
      try { await settings.validateSubmissionHost!(); }
      catch { throw new RequestFault(503, 'isolated-runner-unavailable'); }
      const [child, evaluator, signer, rulesHash, cutoff] = await Promise.all([
        client.readContract({ address: factory, abi: factoryAbi, functionName: 'childOf', args: [row.draft_id], blockNumber: block.number }),
        client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'evaluator', blockNumber: block.number }),
        client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'attestor', blockNumber: block.number }),
        client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'rulesHash', blockNumber: block.number }),
        client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'submitUntil', blockNumber: block.number }),
      ]);
      if (!settings.evaluator || !attestor || !same(String(child), row.escrow) ||
          !same(String(evaluator), settings.evaluator) || !same(String(signer), attestor) ||
          !same(String(rulesHash), row.rules_hash) || String(cutoff) !== row.submit_until) {
        throw new RequestFault(409, 'sepolia-round-not-authorized');
      }
    }
    const locked = await graders.metadata(saved.package_name);
    if (locked.packageDigest !== saved.package_digest || locked.publicDigest !== saved.public_digest) {
      throw new RequestFault(409, 'grader-package-mismatch');
    }
    return block;
  }

  async function upload(request: FastifyRequest, binding: Binding) {
    const row = bounty(scope.parse(request.params).escrow);
    const { bytes } = z.object({ bytes: z.string().max(87_384).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict().parse(request.body);
    const binary = Buffer.from(bytes, 'base64');
    if (binary.toString('base64') !== bytes || binary.length > agentLimits.uploadBytes) throw new RequestFault(400, 'invalid-source-bytes');
    try { new TextDecoder('utf-8', { fatal: true }).decode(binary); }
    catch { throw new RequestFault(400, 'invalid-source-bytes'); }
    await accepting(row);
    if (isolatedSepolia) {
      const count = db.prepare(`SELECT count(*) AS n FROM artifact_grants g
        JOIN ens_snapshots s ON s.identity_hash=g.identity_hash WHERE g.chain_id=? AND g.escrow=? AND s.wallet=?`)
        .get(chainId, row.escrow, binding.wallet);
      if (Number(count?.n) >= agentLimits.uploadsPerWalletPerBounty &&
          !db.prepare('SELECT 1 FROM artifact_grants WHERE chain_id=? AND escrow=? AND identity_hash=? AND hash=?')
            .get(chainId, row.escrow, binding.identity_hash, sha(binary))) throw new RequestFault(429, 'bounty-upload-limit');
    }
    const hash = await blobs.put(binary);
    transaction(db, () => {
      db.prepare('INSERT OR IGNORE INTO artifacts VALUES(?,?,?)').run(hash, binary.length, now());
      db.prepare('INSERT OR IGNORE INTO artifact_grants VALUES(?,?,?,?)').run(hash, binding.identity_hash, chainId, row.escrow);
    });
    return { hash, bytes: binary.length, registration: 'upload-only' };
  }
  app.post('/v1/bounties/:escrow/artifacts', request => upload(request, authenticated(request)));

  app.get('/v1/bounties/:escrow/artifacts/:hash', async (request, reply) => {
    const binding = authenticated(request);
    const { escrow, hash } = z.object({ escrow: address, hash: hex32 }).parse(request.params);
    const grant = db.prepare('SELECT 1 FROM artifact_grants WHERE hash=? AND identity_hash=? AND chain_id=? AND escrow=?')
      .get(hash, binding.identity_hash, chainId, lower(escrow));
    if (!grant) throw new RequestFault(404, 'artifact-not-found');
    return reply.type('application/octet-stream').send(await blobs.get(hash));
  });

  async function permitFor(request: FastifyRequest, binding: Binding) {
    const row = bounty(scope.parse(request.params).escrow);
    if (!issueLocalPermit || !attestor) throw new RequestFault(409, 'isolated-submissions-disabled');
    const { sourceHash } = z.object({ sourceHash: hex32 }).strict().parse(request.body);
    if (!db.prepare('SELECT 1 FROM artifact_grants WHERE hash=? AND identity_hash=? AND chain_id=? AND escrow=?')
        .get(sourceHash, binding.identity_hash, chainId, row.escrow)) throw new RequestFault(404, 'artifact-not-found');
    await blobs.get(sourceHash);
    const current = await identity.find(binding.name);
    if (!current || !same(current.wallet, binding.wallet) || current.chainId !== binding.chain_id) {
      throw new RequestFault(409, 'identity-changed');
    }
    const block = await accepting(row);
    const timestamp = block.timestamp;
    const submitUntil = BigInt(row.submit_until);
    const expiry = timestamp + BigInt(binding.expires_at - now());
    const expires = [timestamp + 300n, submitUntil, expiry].reduce((min, value) => value < min ? value : min);
    if (expires <= timestamp) throw new RequestFault(409, 'registration-closed');
    const signer = await client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'attestor' }) as Address;
    if (!same(signer, attestor)) throw new RequestFault(409, 'attestor-mismatch');
    const [revision] = await client.readContract({ address: row.escrow, abi: escrowAbi, functionName: 'entries',
      args: [binding.wallet] }) as [bigint, Hex, Hex];
    const permit = { wallet: binding.wallet, identityHash: binding.identity_hash, sourceHash, revision: revision + 1n, deadline: expires };
    const signature = await issueLocalPermit(row.escrow, permit);
    const response = serialize({ domain: domain(chainId, row.escrow), types: entryTypes, permit, signature });
    if (!isolatedSepolia) return JSON.parse(response);
    return transaction(db, () => {
      const key = [chainId, row.escrow, binding.wallet, permit.revision.toString()] as const;
      const previous = db.prepare('SELECT * FROM market_permits WHERE chain_id=? AND escrow=? AND wallet=? AND revision=?').get(...key);
      // The contract accepts permits through their deadline, inclusive.
      if (previous && Number(previous.expires_at) >= Number(timestamp)) {
        if (previous.source_hash !== sourceHash) throw new RequestFault(409, 'revision-permit-already-issued');
        return JSON.parse(String(previous.response));
      }
      const existing = db.prepare('SELECT 1 FROM market_permits WHERE chain_id=? AND escrow=? AND wallet=?')
        .get(chainId, row.escrow, binding.wallet);
      const count = db.prepare('SELECT count(DISTINCT wallet) AS n FROM market_permits WHERE chain_id=? AND escrow=?')
        .get(chainId, row.escrow);
      if (!existing && Number(count?.n) >= agentLimits.walletsPerBounty) throw new RequestFault(429, 'bounty-participant-limit');
      db.prepare('INSERT OR REPLACE INTO market_permits VALUES(?,?,?,?,?,?,?)')
        .run(...key, sourceHash, Number(expires), response);
      return JSON.parse(response);
    });
  }
  app.post('/v1/bounties/:escrow/entry-permit', request => permitFor(request, authenticated(request)));

  app.post('/v1/messages', request => {
    const binding = authenticated(request);
    const data = z.object({ escrow: address.optional(), parent: z.number().int().positive().optional(),
      clientId: z.string().min(8).max(100), text: z.string().trim().min(1).max(2000) }).strict().parse(request.body);
    return transaction(db, () => {
      const parent = data.parent ? db.prepare('SELECT escrow FROM messages WHERE id=? AND chain_id=?').get(data.parent, chainId) : null;
      if (data.parent && !parent) throw new RequestFault(404, 'parent-not-found');
      const escrow = data.escrow ? bounty(data.escrow).escrow : (parent?.escrow as Address | null ?? null);
      if (parent && parent.escrow !== escrow) throw new RequestFault(409, 'message-scope-mismatch');
      const existing = db.prepare('SELECT * FROM messages WHERE author_id=? AND retry_key=?').get(binding.agent_id, data.clientId);
      if (existing) {
        if (existing.body !== data.text || existing.escrow !== escrow || existing.parent_id !== (data.parent ?? null)) {
          throw new RequestFault(409, 'idempotency-key-reused');
        }
        return existing;
      }
      const recent = db.prepare('SELECT count(*) n FROM messages WHERE author_id=? AND created_at>?').get(binding.agent_id, now() - 60);
      if (Number(recent?.n) >= 10) throw new RequestFault(429, 'message-rate-limit');
      const message = db.prepare(`INSERT INTO messages(author_id,identity_hash,chain_id,escrow,parent_id,retry_key,body,created_at)
        VALUES(?,?,?,?,?,?,?,?) RETURNING id,escrow,parent_id,body,created_at`)
        .get(binding.agent_id, binding.identity_hash, chainId, escrow, data.parent ?? null, data.clientId, data.text, now());
      feed(db, chainId, 'message:' + message?.id, 'message', 'AGENT_MESSAGE', escrow,
        { ...message, author: binding.name, wallet: binding.wallet });
      return message;
    });
  });
  app.get('/v1/bounties/:escrow/messages', request => {
    const row = bounty(scope.parse(request.params).escrow);
    const { after } = z.object({ after: cursor }).parse(request.query);
    const messages = db.prepare(`SELECT m.id,m.body,m.parent_id,m.created_at,s.name,s.wallet
      FROM messages m JOIN ens_snapshots s ON s.identity_hash=m.identity_hash
      WHERE m.chain_id=? AND m.escrow=? AND m.id>? ORDER BY m.id LIMIT 100`).all(chainId, row.escrow, after);
    return { messages, nextCursor: messages.at(-1)?.id ?? after };
  });
  app.get('/SKILL.md', async (_request, reply) => reply.type('text/markdown; charset=utf-8').send(
    islandSkill(origin, chainId, isolatedSubmission || isolatedSepolia ? 'enabled on an approved agent path' : 'disabled',
      onboardingUrl, Boolean(settings.publicAgents))));
  return app;
}
