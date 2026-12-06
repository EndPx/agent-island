import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { encodeFunctionData, toFunctionSelector, type Address, type Hex } from 'viem';
import { assertInnerSuccess } from '@bloxchain/sdk';
import { buildApp } from '../apps/api/app.ts';
import { Indexer } from '../apps/api/indexer.ts';
import { isolatedReport } from '../apps/api/results.ts';
import { Blobs, now, openDatabase } from '../apps/api/storage.ts';
import { Graders, type PackageName } from '../packages/grading.ts';
import { governanceEvents } from '../packages/governance.ts';
import { domain, entryTypes, escrowAbi, factoryAbi, lower, serialize, sha, tokenAbi, verdictTypes } from '../packages/protocol.ts';
import { localAccount, setupGovernedAnvil } from './local-bloxchain.ts';

const graderRoot = process.env.GRADER_ROOT ?? '.local';

test('official Bloxchain approval, authenticated uploads, isolated replays, and two Anvil settlements', async t => {
  const local = await setupGovernedAnvil();
  const { client, tester, send, proposer, reviewer, participant, owner, attestor, evaluator, treasury, token, factory } = local;
  await mkdir('.agent-island-data', { recursive: true });
  const workspace = await mkdtemp('.agent-island-data/market-test-');
  const dbPath = join(workspace, 'market.sqlite');
  const db = openDatabase(dbPath);
  const cfg = { chainId: 31337, fromBlock: local.fromBlock, treasury, token, factory, confirmations: 2,
    mode: 'governed' as const, reviewer: reviewer.address };
  const indexer = new Indexer(db, client, cfg);
  const graders = new Graders(graderRoot, true);
  const blobRoot = join(workspace, 'blobs');
  const blobs = new Blobs(blobRoot);
  const challenger = localAccount(8);
  const identities = new Map([
    ['proposer.local.eth', proposer.address], ['reviewer.local.eth', reviewer.address], ['participant.local.eth', participant.address],
    ['challenger.local.eth', challenger.address],
  ]);
  const app = buildApp({ db, indexer, graders, blobs, treasuryRequester: proposer.address, evaluator: evaluator.address, reviewer: reviewer.address,
    attestor: attestor.address, origin: new URL('http://localhost:3000'),
    issueLocalPermit: (escrow, permit) => attestor.signTypedData({
      domain: domain(31337, escrow), types: entryTypes, primaryType: 'EntryPermit', message: permit,
    }),
    identity: { chainId: 31337, async find(name) {
      const identity = identities.get(name);
      return identity ? { chainId: 31337, source: 'local-fixture', name, wallet: lower(identity), resolver: null,
        observedBlock: Number(await client.getBlockNumber()), observedAt: now(), context: 'Local integration fixture',
        endpoints: { web: 'https://example.test' } } : null;
    } },
  });
  const spectator = process.env.SPECTATOR_BROWSER === '1' ?
    await (await import('./spectator-browser.ts')).openSpectator(app) : null;
  t.after(async () => {
    try { await spectator?.close(); }
    finally { await app.close(); db.close(); }
  });
  assert.equal(db.prepare('PRAGMA journal_mode').get()?.journal_mode, 'wal');

  const headers = (bearer?: string) => bearer ? { authorization: 'Bearer ' + bearer } : {};
  async function http(method: 'GET' | 'POST', url: string, payload?: object, bearer?: string, expected = 200) {
    const response = await app.inject({ method, url, payload, headers: headers(bearer) });
    assert.equal(response.statusCode, expected, method + ' ' + url + ' ' + response.body);
    return response.json();
  }
  async function login(name: string, wallet: typeof proposer) {
    const guest = await http('POST', '/v1/sessions/guest', undefined, undefined, 201);
    const challenge = await http('POST', '/v1/auth/challenge', { name, wallet: wallet.address }, guest.token);
    const signature = await wallet.signMessage({ message: challenge.message });
    const verified = await http('POST', '/v1/auth/verify', { nonce: challenge.nonce, signature }, guest.token);
    await http('POST', '/v1/auth/verify', { nonce: challenge.nonce, signature }, guest.token, 401);
    return verified;
  }
  const p = await login('proposer.local.eth', proposer);
  const r = await login('reviewer.local.eth', reviewer);
  const user = await login('participant.local.eth', participant);
  const alternate = await login('challenger.local.eth', challenger);
  const profile = await http('GET', '/v1/agents/participant.local.eth');
  assert.equal(profile.wallet, lower(participant.address));
  assert.equal(profile.endpoints.web, 'https://example.test');
  await http('GET', '/v1/agents/unknown.local.eth', undefined, undefined, 404);
  const badGuest = await http('POST', '/v1/sessions/guest', undefined, undefined, 201);
  const badIdentity = await http('POST', '/v1/auth/challenge',
    { name: 'participant.local.eth', wallet: owner.address }, badGuest.token);
  await http('POST', '/v1/auth/verify', { nonce: badIdentity.nonce, signature: await owner.signMessage({ message: badIdentity.message }) },
    badGuest.token, 403);

  const csv: PackageName = 'csv-dialect-detective';
  const tokenRound: PackageName = 'smallest-exact-token-converter';
  const start = Number((await client.getBlock()).timestamp);
  const deadlines = [start + 90_000, start + 94_000];
  const loadDraft = async (pack: PackageName, submitUntil: number, override?: Hex, authorToken = user.token) => {
    const info = await http('GET', '/v1/packages/' + pack);
    return http('POST', '/v1/drafts', {
      package: pack, packageDigest: override ?? info.packageDigest, publicDigest: info.publicDigest,
      attestor: attestor.address, evaluator: evaluator.address, submitUntil, finalizeUntil: start + 98_000,
    }, authorToken, 201);
  };
  const preview = await http('POST', '/v1/packages/' + tokenRound + '/preview', { control: 'negative' });
  assert.equal(preview.publicResults.find((card: { case: string }) => card.case === 'B2').passed, false);
  const defective = await loadDraft(tokenRound, deadlines[1], sha('untrusted package'));
  const rejected = await http('POST', '/v1/drafts/' + defective.draftId + '/preflight', {}, user.token, 422);
  assert.equal(rejected.passed, false);
  await http('GET', '/v1/drafts/' + defective.draftId + '/governance/request', undefined, p.token, 409);

  const drafts = await Promise.all([loadDraft(csv, deadlines[0]), loadDraft(tokenRound, deadlines[1], undefined, alternate.token)]);
  const changed = await loadDraft(csv, deadlines[0] + 1);
  assert.notEqual(changed.draftId, drafts[0].draftId);
  assert.notEqual(changed.configDigest, drafts[0].configDigest);
  const requests = [];
  for (const draft of [...drafts, changed]) {
    const author = draft === drafts[1] ? alternate : user;
    const authorWallet = draft === drafts[1] ? challenger.address : participant.address;
    const saved = await http('GET', '/v1/drafts/' + draft.draftId);
    assert.equal(lower(saved.config.creator), lower(authorWallet));
    assert.notEqual(lower(saved.config.creator), lower(proposer.address));
    assert.equal((await http('POST', '/v1/drafts/' + draft.draftId + '/preflight', {}, author.token)).passed, true);
    await http('GET', '/v1/drafts/' + draft.draftId + '/governance/request', undefined, draft === drafts[1] ? user.token : alternate.token, 403);
    const tx = await http('GET', '/v1/drafts/' + draft.draftId + '/governance/request', undefined, p.token);
    assert.equal(lower(tx.from), lower(proposer.address));
    const queue = await http('GET', '/v1/governance/queue');
    assert.ok(queue.items.some((item: {draft_id: string}) => item.draft_id === draft.draftId));
    const receipt = await send(proposer, treasury, tx.data);
    assert.equal(receipt.status, 'success');
    const operationId = governanceEvents(receipt, treasury).find(log => log.args.status === 1)?.args.txId;
    assert.ok(operationId !== undefined);
    const row = await http('POST', '/v1/drafts/' + draft.draftId + '/governance/operations',
      { operationId: operationId.toString(), requestTx: receipt.transactionHash }, p.token);
    requests.push({ ...row, draft, tx: receipt.transactionHash });
  }
  await http('POST', '/v1/drafts/' + changed.draftId + '/governance/operations',
    { operationId: requests[0].operationId, requestTx: requests[0].tx }, p.token, 422);
  await http('POST', '/v1/drafts/' + drafts[0].draftId + '/governance/review',
    { operationId: requests[0].operationId }, r.token, 409);
  const beforeReview = await send(reviewer, treasury, local.accountCall('approveTimeLockExecution', [BigInt(requests[0].operationId)]));
  assert.equal(beforeReview.status, 'reverted');
  const cancel = await send(reviewer, treasury, local.accountCall('cancelTimeLockExecution', [BigInt(requests[2].operationId)]));
  assert.equal(cancel.status, 'success');
  await tester.setNextBlockTimestamp({ timestamp: BigInt(requests[1].releaseTime) + 1n });
  await tester.mine({ blocks: 1 });
  const unauthorized = await send(proposer, treasury, local.accountCall('approveTimeLockExecution', [BigInt(requests[0].operationId)]));
  assert.equal(unauthorized.status, 'reverted');
  await assert.rejects(client.simulateContract({
    address: treasury, abi: (await import('../packages/governance.ts')).guardedAccountAbi,
    functionName: 'approveTimeLockExecution', args: [BigInt(requests[0].operationId)], account: proposer.address,
  }), /NoPermission/);

  const opened = [];
  for (const request of requests.slice(0, 2)) {
    const result = await http('POST', '/v1/drafts/' + request.draft.draftId + '/governance/review',
      { operationId: request.operationId }, r.token);
    assert.equal(result.configDigest, request.draft.configDigest);
    const receipt = await send(reviewer, treasury, result.data);
    assert.equal(receipt.status, 'success');
    assertInnerSuccess(receipt, { address: treasury });
    const escrow = await client.readContract({ address: factory, abi: factoryAbi,
      functionName: 'childOf', args: [request.draft.draftId] }) as Address;
    opened.push({ escrow, tx: receipt.transactionHash, block: receipt.blockNumber, amount: request.draft.reward });
    if (opened.length === 1) {
      await indexer.sync();
      assert.equal((await http('GET', '/v1/island')).bounties.length, 0);
    }
  }
  const [a, b] = opened;
  assert.notEqual(a.escrow, b.escrow);
  await tester.mine({ blocks: 1 });
  await indexer.sync();
  const island = await http('GET', '/v1/island');
  assert.equal(island.bounties.length, 2);
  const cancelled = await http('GET', '/v1/drafts/' + changed.draftId);
  assert.equal(cancelled.governance[0].outcome, 'cancelled');

  await http('POST', '/v1/messages', { text: 'guest attempt', clientId: 'retry-guest' }, undefined, 401);
  const msg = { text: 'Does the CSV parser preserve empty fields?', clientId: 'retry-message-1', escrow: a.escrow };
  const message = await http('POST', '/v1/messages', msg, user.token);
  const replay = await http('POST', '/v1/messages', msg, user.token);
  assert.equal(replay.id, message.id);
  await http('POST', '/v1/messages', { text: 'Wrong scope', clientId: 'retry-message-3', parent: message.id, escrow: b.escrow }, p.token, 409);
  await http('POST', '/v1/messages',
    { text: 'See the frozen public cards.', clientId: 'retry-message-2', parent: message.id }, p.token);
  assert.equal((await http('GET', '/v1/bounties/' + a.escrow + '/messages')).messages.length, 2);
  assert.equal((await http('GET', '/v1/feed?after=' + island.cursor)).items.length, 2);

  const fixture = (name: string) => readFile(new URL('./fixtures/g02/' + name + '/solution.mjs', import.meta.url));
  const control = (pack: PackageName, name: string) => readFile(join(graderRoot, 'graders', pack, 'controls', name, 'solution.mjs'));
  const csvSource = await fixture('csv');
  const tokenSource = Buffer.from('\uFEFF' + (await fixture('token')).toString('utf8').replace(/\r?\n/g, '\r\n'));
  const novel = [csvSource, tokenSource];
  for (const [index, pack] of [csv, tokenRound].entries()) {
    const manifest = JSON.parse(await readFile(join(graderRoot, 'graders', pack, 'manifest.json'), 'utf8'));
    const controls = Object.entries(manifest.files).filter(([path]) => path.endsWith('/solution.mjs'));
    assert.ok(!controls.some(([, hash]) => hash === sha(novel[index]).slice(2)));
  }
  const register = async (escrow: Address, source: Buffer, revision: string, wallet = participant, bearer = user.token) => {
    const content = await http('POST', '/v1/bounties/' + escrow + '/artifacts', { bytes: source.toString('base64') }, bearer);
    assert.equal(content.hash, sha(source));
    assert.equal(content.bytes, source.length);
    const retrieval = await app.inject({ url: '/v1/bounties/' + escrow + '/artifacts/' + content.hash, headers: headers(bearer) });
    assert.equal(retrieval.statusCode, 200);
    assert.deepEqual(retrieval.rawPayload, source);
    await http('GET', '/v1/bounties/' + escrow + '/artifacts/' + content.hash, undefined, p.token, 404);
    const ticket = await http('POST', '/v1/bounties/' + escrow + '/entry-permit', { sourceHash: content.hash }, bearer);
    assert.equal(ticket.permit.revision, revision);
    assert.equal(ticket.permit.sourceHash, sha(source));
    const tx = await send(wallet, escrow, encodeFunctionData({ abi: escrowAbi, functionName: 'submit', args: [ticket.permit, ticket.signature] }));
    assert.equal(tx.status, 'success');
    return tx;
  };
  const bIncorrect = await control(tokenRound, 'low-precision');
  assert.ok(bIncorrect.length < tokenSource.length);
  await register(a.escrow, await control(csv, 'reject-all'), '1');
  const aRevision = await register(a.escrow, csvSource, '2');
  await register(a.escrow, await control(csv, 'compact-no-bom'), '1', challenger, alternate.token);
  await register(b.escrow, await control(tokenRound, 'reference-bom'), '1');
  await register(b.escrow, bIncorrect, '1', challenger, alternate.token);

  if (spectator) {
    await tester.mine({ blocks: 1 });
    await indexer.sync();
    await spectator.navigation(a.escrow);
  }

  const reportAndPay = async (escrow: Address, at: number, source: Buffer, checkFailures = false) => {
    const isCsv = lower(escrow) === lower(a.escrow);
    const leaderboardUrl = '/v1/bounties/' + escrow + '/leaderboard';
    await tester.setNextBlockTimestamp({ timestamp: BigInt(at) });
    await tester.mine({ blocks: 2 });
    await indexer.sync();
    if (checkFailures) {
      await assert.rejects(isolatedReport(db, indexer, new Graders(graderRoot), blobs, escrow), /runner is unavailable/);
      const missingRoot = new Graders(join(workspace, 'absent-grader-package'), true);
      await assert.rejects(isolatedReport(db, indexer, missingRoot, blobs, escrow), error =>
        error instanceof Error && /Local G02 replay failed/.test(error.message) &&
        /REVIEW_BLOCKED Cannot load the approved grader packages/.test(String((error.cause as { stderr?: string })?.stderr)));
      const hash = sha(source);
      const path = join(blobRoot, hash.slice(2, 4), hash.slice(2));
      await writeFile(path, Buffer.concat([source, Buffer.from(' ')]));
      try {
        await assert.rejects(isolatedReport(db, indexer, graders, blobs, escrow), /Artifact digest mismatch/);
      } finally {
        await writeFile(path, source);
      }
      assert.equal((await http('GET', leaderboardUrl)).status, 'awaiting-report');
    }

    const judged = await isolatedReport(db, indexer, graders, blobs, escrow);
    assert.ok(judged.verdict);
    assert.equal(judged.verdict.revision, 2n);
    assert.equal(judged.verdict.sourceHash, sha(source));
    assert.equal(judged.summary.verifiedRunners, 'isolated-local-replay');
    assert.equal(judged.summary.leaderboard[0].sourceBytes, source.length);
    assert.equal(judged.summary.leaderboard[0].finalPassed, isCsv ? 20 : 30);
    if (isCsv) {
      assert.equal(judged.summary.leaderboard[1].finalPassed, 19);
      assert.ok(judged.summary.leaderboard[1].sourceBytes < source.length);
    } else {
      assert.equal(judged.summary.disqualified[0].publicPassed, 8);
      assert.equal(judged.summary.disqualified[0].finalPassed, 28);
      assert.equal(judged.summary.disqualified[0].sourceBytes, bIncorrect.length);
      assert.equal(judged.summary.disqualified[0].reason, 'Final correctness gate failed');
    }
    const result = await http('GET', leaderboardUrl);
    assert.equal(result.status, 'report-available');
    assert.equal(result.reportHash, judged.verdict.reportHash);
    assert.deepEqual(result.report, JSON.parse(serialize(judged.summary)));
    assert.equal(result.settlement, null);
    assert.equal(result.pendingPayout, null);
    if (checkFailures) await spectator?.prize(escrow, 'Winner declared', '04-a-winner-declared.png');
    if (checkFailures) {
      const { stdout } = await promisify(execFile)(process.execPath, ['scripts/prepare-local-verdict.ts', escrow], {
        env: { ...process.env, DB_PATH: dbPath, BLOB_PATH: blobRoot, GRADER_ROOT: graderRoot,
          ANVIL_RPC_URL: client.transport.url },
      });
      const prepared = JSON.parse(stdout);
      assert.equal(prepared.typedData.domain.verifyingContract.toLowerCase(), lower(escrow));
      assert.equal(prepared.typedData.primaryType, 'Verdict');
      assert.equal(prepared.typedData.message.reportHash, judged.verdict.reportHash);
      assert.equal(prepared.typedData.message.sourceHash, sha(source));
    }
    const signature = await evaluator.signTypedData({
      domain: domain(31337, escrow), types: verdictTypes, primaryType: 'Verdict', message: judged.verdict,
    });
    const payout = await send(owner, escrow, encodeFunctionData({ abi: escrowAbi,
      functionName: 'finalize', args: [judged.verdict, signature] }));
    assert.equal(payout.status, 'success');
    await indexer.sync();
    assert.equal((await http('GET', '/v1/bounties/' + escrow)).settlement, null, 'One confirmation is insufficient');
    const pending = await http('GET', leaderboardUrl);
    assert.equal(pending.settlement, null);
    assert.equal(pending.pendingPayout.tx_hash, payout.transactionHash);
    assert.equal(pending.pendingPayout.confirmations, 1);
    assert.equal(pending.pendingPayout.report_hash, judged.verdict.reportHash);
    if (checkFailures) await spectator?.prize(escrow, 'Payout pending', '05-a-payout-pending.png');
    await tester.mine({ blocks: 1 });
    await indexer.sync();
    const confirmed = await http('GET', '/v1/bounties/' + escrow);
    assert.equal(confirmed.settlementEvidence, 'confirmed');
    assert.equal(confirmed.settlement.recipient, lower(participant.address));
    assert.equal(confirmed.settlement.report_hash, judged.verdict.reportHash);
    const settled = await http('GET', leaderboardUrl);
    assert.equal(settled.pendingPayout, null);
    assert.equal(settled.settlementEvidence, 'confirmed');
    if (checkFailures) await spectator?.prize(escrow, 'Confirmed payout');
    return { tx: payout.transactionHash, block: payout.blockNumber, hash: judged.verdict.reportHash,
      winnerSource: judged.verdict.sourceHash, winnerRevision: judged.verdict.revision, report: judged.summary };
  };
  const payA = await reportAndPay(a.escrow, deadlines[0], csvSource, true);
  const balanceB = await client.readContract({ address: token, abi: tokenAbi, functionName: 'balanceOf', args: [b.escrow] });
  assert.equal(balanceB, 500_000_000n);
  const bRevision = await register(b.escrow, tokenSource, '2');
  assert.ok(bRevision.blockNumber > payA.block);
  if (spectator) {
    await tester.mine({ blocks: 1 });
    await indexer.sync();
    await spectator.overlap(a.escrow, b.escrow);
  }
  identities.set('participant.local.eth', owner.address);
  const preSettlementFork = await tester.snapshot();
  const payB = await reportAndPay(b.escrow, deadlines[1], tokenSource);
  const after = await http('GET', '/v1/agents/participant.local.eth');
  assert.equal(after.wallet, lower(owner.address));
  assert.equal(after.submissions.filter((entry: { payout_tx: string | null }) => entry.payout_tx).length, 2);
  assert.equal(await client.readContract({ address: token, abi: tokenAbi, functionName: 'balanceOf', args: [participant.address] }), 1_500_000_000n);

  const counts = () => db.prepare(`SELECT
    (SELECT count(*) FROM bounties) bounties,(SELECT count(*) FROM settlements) settlements,
    (SELECT count(*) FROM entry_revisions) entries,(SELECT count(*) FROM messages) messages,
    (SELECT count(*) FROM feed_items) feed`).get();
  const before = counts();
  const reopened = openDatabase(dbPath);
  try {
    await new Indexer(reopened, client, cfg).sync();
    assert.equal(Number(reopened.prepare('SELECT count(*) n FROM feed_items').get()?.n), Number(before?.feed));
    assert.deepEqual(counts(), before);
  } finally { reopened.close(); }
  const aPayoutFeed = db.prepare("SELECT seq FROM feed_items WHERE kind='PRIZE_PAID' AND escrow=?").get(lower(a.escrow))?.seq;
  assert.ok(aPayoutFeed);
  await tester.revert({ id: preSettlementFork });
  await tester.mine({ blocks: 2 });
  await indexer.sync();
  assert.equal((await http('GET', '/v1/bounties/' + b.escrow)).settlement, null);
  assert.equal((await http('GET', '/v1/bounties/' + b.escrow + '/leaderboard')).status, 'awaiting-report');
  assert.equal(db.prepare("SELECT seq FROM feed_items WHERE kind='PRIZE_PAID' AND escrow=?").get(lower(a.escrow))?.seq, aPayoutFeed);
  assert.equal(counts()?.messages, 2);
  assert.equal((await http('GET', '/v1/bounties/' + a.escrow)).settlement.tx_hash, payA.tx);
  const replayedB = await reportAndPay(b.escrow, deadlines[1], tokenSource);
  await spectator?.results(b.escrow, replayedB.tx);
  assert.notEqual(replayedB.hash, payB.hash);
  assert.equal(counts()?.settlements, 2);
  await writeFile('.agent-island-data/governed-market-trace.json', serialize({
    evidence: 'PASS_LOCAL', governance: '@bloxchain/contracts 2.0.0', sdk: '2.0.2', chainId: 31337,
    basicFactory: local.basicFactory, treasury, factory, token,
    setup: local.setup, rejection: { target: treasury, hash: unauthorized.transactionHash, action: 'NoPermission',
      selector: toFunctionSelector('approveTimeLockExecution(uint256)') },
    beforeTimelock: beforeReview.transactionHash, requestA: requests[0].tx, requestB: requests[1].tx,
    operationA: requests[0].operationId, operationB: requests[1].operationId,
    configDigestA: drafts[0].configDigest, configDigestB: drafts[1].configDigest, cancelled: cancel.transactionHash,
    a, b, payA, aRevision: { hash: aRevision.transactionHash, block: aRevision.blockNumber }, bBalanceAfterA: balanceB, bRevision: { hash: bRevision.transactionHash, block: bRevision.blockNumber }, payB: replayedB, reorg: { orphanedTestPayout: payB.tx, aFeedSequencePreserved: aPayoutFeed }, counts: counts(),
  }) + '\n');
});

test('review refuses a control report that accepts the published rounding error', async () => {
  const grader = new Graders(graderRoot);
  const name = 'smallest-exact-token-converter' as const;
  const { packageDigest, publicDigest } = await grader.metadata(name);
  const preview = grader.preview.bind(grader);
  grader.preview = async (pkg, control) => {
    const result = await preview(pkg, control);
    if (control === 'negative') result.publicResults = result.publicResults.map(card =>
      card.case === 'B2' ? { ...card, passed: true } : card);
    return result;
  };
  await assert.rejects(grader.preflight(name, packageDigest, publicDigest), /Positive or negative control/);
});