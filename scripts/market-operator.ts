import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MetaTransactionSigner, TxAction } from '@bloxchain/sdk';
import { createPublicClient, encodeFunctionData, hashTypedData, http, parseEventLogs, toFunctionSelector,
  type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { z } from 'zod';
import { Graders, type PackageName } from '../packages/grading.ts';
import { assertOperation, assertSeparation, governanceEvents, guardedAccountAbi, officialLineage, operation, requestOpening } from '../packages/governance.ts';
import { calldataDigest, domain, escrowAbi, factoryAbi, lower, openingData, same, serialize, tokenAbi, verdictTypes } from '../packages/protocol.ts';
import { verifyOpeningApproval } from '../packages/opening-evidence.ts';
import { now, openDatabase } from '../apps/api/storage.ts';
import { hash32, marketSigner, signerAddress } from './market-signers.ts';

const cfg = z.object({ RPC_URL: z.url(), FACTORY: signerAddress, TOKEN: signerAddress, TREASURY: signerAddress,
  PROPOSER: signerAddress, REVIEWER: signerAddress, BROADCASTER: signerAddress, ATTESTOR: signerAddress, EVALUATOR: signerAddress,
  ATTESTOR_VALIDATION_ESCROW: signerAddress, DB_PATH: z.string().min(1), GRADER_ROOT: z.string().min(1),
  MARKET_JOB_DIR: z.string().min(1) }).parse(process.env);
const actor = z.enum(['requester', 'reviewer', 'evaluator']).parse(process.argv[2]);
const file = join(cfg.MARKET_JOB_DIR, actor + '.json');
const job = process.argv[3] === 'verify' ? { action: 'verify' } as const : z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('request'), draft: hash32 }),
  z.strictObject({ action: z.literal('review'), draft: hash32 }),
  z.strictObject({ action: z.literal('relay-opening'), draft: hash32 }),
  z.strictObject({ action: z.literal('payout'), escrow: signerAddress }),
  z.strictObject({ action: z.literal('refund'), escrow: signerAddress }),
]).parse(JSON.parse(await readFile(file, 'utf8')));
const rpc = createPublicClient({ chain: sepolia, transport: http(cfg.RPC_URL, { timeout: 10_000, retryCount: 1 }) });
await officialLineage(rpc, cfg.TREASURY);
const expected = actor === 'requester' ? cfg.PROPOSER : actor === 'reviewer' ? cfg.REVIEWER : cfg.EVALUATOR;
const signer = await marketSigner(expected, cfg.RPC_URL);
const openingSelector = toFunctionSelector('createFunded((bytes32,bytes32,address,address,address,uint256,uint64,uint64))');
const role = (escrow: Address, name: string, blockNumber?: bigint) =>
  rpc.readContract({ address: escrow, abi: escrowAbi, functionName: name, blockNumber });
if (actor === 'evaluator') {
  if (!same(String(await role(cfg.ATTESTOR_VALIDATION_ESCROW, 'evaluator')), signer.address) ||
      !same(String(await role(cfg.ATTESTOR_VALIDATION_ESCROW, 'attestor')), cfg.ATTESTOR)) throw new Error('Escrow signer mismatch');
  if (!same(signer.address, cfg.BROADCASTER)) throw new Error('This deployment requires the configured broadcaster to match its evaluator');
  const relayRoles = await rpc.readContract({ address: cfg.TREASURY, abi: guardedAccountAbi, functionName: 'getWalletRoles',
    args: [signer.address], account: cfg.REVIEWER }) as Hex[];
  if (!relayRoles.length) throw new Error('Evaluator wallet has no governed broadcaster role');
} else {
  await assertSeparation(rpc, cfg.TREASURY, openingSelector, cfg.PROPOSER, cfg.REVIEWER);
}
if (job.action === 'verify') {
  console.log('Verified Sepolia ' + actor + ' ' + signer.address);
} else {
  const db = openDatabase(cfg.DB_PATH);
  try {
    if ('draft' in job) {
      const draftId = job.draft;
      const draft = db.prepare('SELECT * FROM drafts WHERE chain_id=11155111 AND draft_id=?').get(draftId);
      if (!draft) throw new Error('Operator-selected draft not found');
      const fields = JSON.parse(String(draft.config_json));
      const calldata = draft.calldata as Hex;
      const configDigest = calldataDigest(calldata);
      const data = openingData({ ...fields, reward: BigInt(fields.reward),
        submitUntil: BigInt(fields.submitUntil), finalizeUntil: BigInt(fields.finalizeUntil) });
      if (!same(data, calldata) || configDigest !== draft.config_digest || !same(fields.draftId, draftId) ||
          !same(fields.attestor, cfg.ATTESTOR) || !same(fields.evaluator, cfg.EVALUATOR) || same(fields.creator, cfg.REVIEWER)) {
        throw new Error('Draft violates the exact deployment policy');
      }
      const block = await rpc.getBlock();
      const [child, funds, allowance] = await Promise.all([
        rpc.readContract({ address: cfg.FACTORY, abi: factoryAbi, functionName: 'childOf', args: [draftId] }),
        rpc.readContract({ address: cfg.TOKEN, abi: tokenAbi, functionName: 'balanceOf', args: [cfg.TREASURY] }),
        rpc.readContract({ address: cfg.TOKEN, abi: tokenAbi, functionName: 'allowance', args: [cfg.TREASURY, cfg.FACTORY] }),
      ]);
      if (!/^0x0{40}$/.test(String(child))) throw new Error('Draft already has an escrow: ' + child);
      if (block.timestamp >= BigInt(fields.submitUntil) || (funds as bigint) < BigInt(fields.reward) ||
          (allowance as bigint) < BigInt(fields.reward) || (allowance as bigint) > 1_500_000_001n) {
        throw new Error('Draft is closed or the treasury needs a bounded balance and allowance');
      }
      const grader = new Graders(cfg.GRADER_ROOT);
      const approvalFile = join(cfg.MARKET_JOB_DIR, 'approved', draftId + '.json');
      if (job.action === 'request' && actor === 'requester') {
        const delay = await rpc.readContract({ address: cfg.TREASURY, abi: guardedAccountAbi, functionName: 'getTimeLockPeriodSec' }) as bigint;
        if (block.timestamp + delay + 3600n >= BigInt(fields.submitUntil)) throw new Error('Draft closes too soon after the timelock');
        const proof = await grader.preflight(draft.package_name as PackageName, draft.package_digest as Hex, draft.public_digest as Hex);
        db.prepare('INSERT OR REPLACE INTO preflights VALUES(?,?,?,?,?,?)')
          .run(11155111, draftId, configDigest, 1, serialize(proof), now());
        const receipt = await signer.send(rpc, 'req-' + draftId, cfg.TREASURY, requestOpening(cfg.FACTORY, calldata, 11155111));
        const events = governanceEvents(receipt, cfg.TREASURY).filter(log => log.args.status === 1 &&
          same(log.args.target, cfg.FACTORY) && same(log.args.requester, cfg.PROPOSER));
        if (events.length !== 1) throw new Error('Could not verify the new governed operation');
        const id = events[0].args.txId;
        const pending = await operation(rpc, cfg.TREASURY, id, cfg.PROPOSER);
        assertOperation(pending, cfg.PROPOSER, cfg.FACTORY, calldata, 11155111);
        db.prepare(`INSERT OR IGNORE INTO governance_operations
          (chain_id,account,operation_id,draft_id,target,selector,config_digest,request_tx,requester,release_time,outcome)
          VALUES(11155111,?,?,?,?,?,?,?,?,?,'pending')`)
          .run(lower(cfg.TREASURY), id.toString(), draftId, lower(cfg.FACTORY), openingSelector, configDigest,
            receipt.transactionHash, lower(cfg.PROPOSER), pending.releaseTime.toString());
        console.log(serialize({ draftId, requestTx: receipt.transactionHash, operationId: id, releaseTime: pending.releaseTime }));
      } else {
        const saved = db.prepare(`SELECT * FROM governance_operations WHERE chain_id=11155111 AND account=? AND draft_id=? AND config_digest=?
          ORDER BY length(operation_id) DESC,operation_id DESC LIMIT 1`).get(lower(cfg.TREASURY), draftId, configDigest);
        if (!saved) throw new Error('Wait for the verified requester receipt');
        const operationId = BigInt(String(saved.operation_id));
        const record = await operation(rpc, cfg.TREASURY, operationId, cfg.REVIEWER);
        assertOperation(record, cfg.PROPOSER, cfg.FACTORY, calldata, 11155111);
        if (job.action === 'review' && actor === 'reviewer') {
          if (record.status !== 1 || record.releaseTime > block.timestamp) throw new Error('Operation is outside the approval window');
          await grader.preflight(draft.package_name as PackageName, draft.package_digest as Hex, draft.public_digest as Hex);
          await rpc.call({ account: cfg.TREASURY, to: cfg.FACTORY, data: calldata });
          const item = guardedAccountAbi.find(entry => entry.type === 'function' && entry.name === 'approveTimeLockExecutionWithMetaTx');
          if (!item || item.type !== 'function') throw new Error('Missing governed approval ABI');
          const selector = toFunctionSelector(item);
          const encoder = new MetaTransactionSigner(rpc, undefined, cfg.TREASURY, sepolia);
          const params = await rpc.readContract({ address: cfg.TREASURY, abi: guardedAccountAbi, functionName: 'createMetaTxParams',
            args: [cfg.TREASURY, selector, TxAction.SIGN_META_APPROVE, 1800n, 15_000_000_000n, cfg.REVIEWER], account: cfg.REVIEWER }) as
            Parameters<typeof encoder.createUnsignedMetaTransactionForExisting>[1];
          const meta = await encoder.createUnsignedMetaTransactionForExisting(operationId, params);
          const signature = await signer.sign(hashTypedData(await encoder.buildTypedData(meta)));
          const signed = await encoder.createSignedMetaTransactionWithSignature(meta, signature);
          const approval = encodeFunctionData({ abi: guardedAccountAbi, functionName: item.name, args: [signed] });
          await rpc.call({ account: cfg.BROADCASTER, to: cfg.TREASURY, data: approval });
          await writeFile(approvalFile, serialize({ approval, operationId, configDigest }), { mode: 0o600, flush: true });
          console.log(serialize({ draftId, operationId, state: 'reviewer-signed' }));
        } else if (job.action === 'relay-opening' && actor === 'evaluator' && same(signer.address, cfg.BROADCASTER)) {
          const prepared = JSON.parse(await readFile(approvalFile, 'utf8'));
          if (prepared.configDigest !== configDigest || prepared.operationId !== operationId.toString()) throw new Error('Wrong reviewed operation');
          const receipt = await signer.send(rpc, 'open-' + draftId, cfg.TREASURY, prepared.approval as Hex);
          if (!await verifyOpeningApproval(rpc, receipt, { chainId: 11155111, treasury: cfg.TREASURY, factory: cfg.FACTORY,
            requester: cfg.PROPOSER, reviewer: cfg.REVIEWER, broadcaster: cfg.BROADCASTER, calldata, operationId,
            requestHash: saved.request_tx as Hex, directReady: false })) throw new Error('Opening approval receipt did not match');
          const escrow = await rpc.readContract({ address: cfg.FACTORY, abi: factoryAbi, functionName: 'childOf', args: [draftId] }) as Address;
          exactTransfer(receipt, cfg.TREASURY, escrow, BigInt(fields.reward));
          console.log(serialize({ draftId, escrow, openingTx: receipt.transactionHash, amount: fields.reward }));
        } else throw new Error('Job does not belong to this signer');
      }
    } else {
      if (actor !== 'evaluator') throw new Error('Only the evaluator service may settle');
      const escrow = lower(job.escrow);
      const bounty = db.prepare('SELECT * FROM bounties WHERE chain_id=11155111 AND escrow=?').get(escrow);
      if (!bounty || !same(String(await role(escrow, 'evaluator')), signer.address)) throw new Error('Escrow is not indexed for this evaluator');
      const report = db.prepare('SELECT * FROM reports WHERE chain_id=11155111 AND escrow=? AND stale=0 ORDER BY created_at DESC LIMIT 1').get(escrow);
      const summary = report && JSON.parse(String(report.published_json));
      const chainBlock = await rpc.getBlock();
      const amount = BigInt(String(bounty.reward));
      if (job.action === 'refund') {
        if (chainBlock.timestamp < BigInt(String(bounty.finalize_until))) throw new Error('Refund timeout has not elapsed');
        const data = encodeFunctionData({ abi: escrowAbi, functionName: 'refund' });
        const receipt = await signer.send(rpc, 'refund-' + escrow, escrow, data);
        exactTransfer(receipt, escrow, cfg.TREASURY, amount);
        console.log(serialize({ escrow, refundTx: receipt.transactionHash, recipient: cfg.TREASURY, amount }));
      } else {
        if (!report || summary?.status !== 'winner' || summary.verifiedRunners !== 'isolated-host-replay' ||
            summary.reportHash !== report.report_hash) throw new Error('Wait for a verified host grading report');
        const anchor = await rpc.getBlock({ blockNumber: BigInt(Number(report.anchor_block)) });
        if (!same(anchor.hash, String(report.anchor_hash))) throw new Error('Report anchor was reorganized');
        const winner = summary.leaderboard[0];
        const entry = db.prepare(`SELECT * FROM entry_revisions WHERE chain_id=11155111 AND escrow=? AND wallet=?
          AND block_number=? AND tx_index=? AND log_index=?`).get(escrow, lower(winner.wallet), winner.position.blockNumber,
          winner.position.transactionIndex, winner.position.logIndex);
        if (!entry || entry.source_hash !== winner.sourceHash) throw new Error('Report does not match the winning registered bytes');
        const message = { rulesHash: bounty.rules_hash as Hex, winner: entry.wallet as Address, revision: BigInt(String(entry.revision)),
          sourceHash: entry.source_hash as Hex, reportHash: report.report_hash as Hex };
        const digest = hashTypedData({ domain: domain(11155111, escrow), types: verdictTypes, primaryType: 'Verdict', message });
        const signature = await signer.sign(digest);
        const data = encodeFunctionData({ abi: escrowAbi, functionName: 'finalize', args: [message, signature] });
        const receipt = await signer.send(rpc, 'payout-' + escrow, escrow, data);
        exactTransfer(receipt, escrow, message.winner, amount);
        console.log(serialize({ escrow, payoutTx: receipt.transactionHash, recipient: message.winner, amount, reportHash: message.reportHash }));
      }
    }
  } finally { db.close(); }
}

function exactTransfer(receipt: Awaited<ReturnType<typeof rpc.waitForTransactionReceipt>>, from: Address, to: Address, amount: bigint) {
  const matches = parseEventLogs({ abi: tokenAbi, eventName: 'Transfer', logs: receipt.logs }).filter(event => {
    const args = event.args as unknown as { from: Address; to: Address; value: bigint };
    return same(event.address, cfg.TOKEN) && same(args.from, from) && same(args.to, to) && args.value === amount;
  });
  if (matches.length !== 1) throw new Error('Receipt lacks the exact configured token transfer');
}
