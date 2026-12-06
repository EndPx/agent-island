import { createPublicClient, encodeFunctionData, getAddress, hashTypedData, http, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { foundry, sepolia } from 'viem/chains';
import { Indexer } from '../apps/api/indexer.ts';
import { isolatedReport } from '../apps/api/results.ts';
import { Blobs, openDatabase } from '../apps/api/storage.ts';
import { requireHostPreflight } from '../packages/host-preflight.ts';
import { Graders, isLoopbackAnvil } from '../packages/grading.ts';
import { domain, escrowAbi, same, serialize, verdictTypes } from '../packages/protocol.ts';

const [escrowInput, suppliedSignature] = process.argv.slice(2);
const live = process.env.SEPOLIA_SETTLEMENT === '1';
const rpc = live ? process.env.RPC_URL : process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:18545';
if (!escrowInput || !process.env.DB_PATH || !process.env.GRADER_ROOT || !rpc || (!live && !isLoopbackAnvil(rpc))) {
  throw new Error('Set DB_PATH, GRADER_ROOT and the RPC for the explicitly selected network. Pass the escrow.');
}
const escrow = getAddress(escrowInput);
if (live) {
  if (!process.env.SEPOLIA_ESCROW || !same(getAddress(process.env.SEPOLIA_ESCROW), escrow)) {
    throw new Error('Sepolia settlement is restricted to the operator-selected escrow');
  }
  await requireHostPreflight(process.env.G02_HOST_PREFLIGHT);
}
const client = createPublicClient({ chain: live ? sepolia : foundry, transport: http(rpc) });
const chainId = await client.getChainId();
if (chainId !== (live ? 11155111 : 31337)) throw new Error('Settlement RPC reported the wrong chain');
const db = openDatabase(process.env.DB_PATH);
try {
  const mount = db.prepare('SELECT * FROM chain_mounts WHERE chain_id=?').get(chainId) as
    { factory: Address; token: Address; treasury: Address } | undefined;
  if (!mount) throw new Error('Index the funded round first');
  const indexer = new Indexer(db, client, { ...mount, chainId, fromBlock: 0n, mode: 'governed', confirmations: 2 });
    const blobs = new Blobs(process.env.BLOB_PATH ?? '.agent-island-data/blobs');
  const published = db.prepare('SELECT escrow FROM bounties WHERE chain_id=? AND escrow=?').get(chainId, escrow.toLowerCase());
  if (!published) throw new Error('Escrow is absent from the governed index');
  if (suppliedSignature === '--refund') {
    const evaluator = getAddress(process.env.EVALUATOR ?? '');
    const data = encodeFunctionData({ abi: escrowAbi, functionName: 'refund' });
    await client.call({ account: evaluator, to: escrow, data });
    console.log(serialize({ chainId, to: escrow, value: '0', data, recipient: mount.treasury }));
    process.exitCode = 0;
  } else {
    const report = await isolatedReport(db, indexer, new Graders(process.env.GRADER_ROOT, true), blobs, escrow, live);
    if (!report.verdict) {
      console.log(serialize({ ...report.summary, verdict: null }));
    } else {
      const typed = { domain: domain(chainId, escrow), types: verdictTypes, primaryType: 'Verdict', message: report.verdict } as const;
      const evaluator = await client.readContract({ address: escrow, abi: escrowAbi, functionName: 'evaluator' }) as Address;
      if (live && (!process.env.EVALUATOR || !same(getAddress(process.env.EVALUATOR), evaluator))) {
        throw new Error('Configured evaluator does not match the escrow');
      }
      if (!suppliedSignature) {
        const types = { ...verdictTypes, EIP712Domain: [
          { name: 'name', type: 'string' }, { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' },
        ] };
        console.log(serialize({ evaluator, digest: hashTypedData(typed), typedData: { ...typed, types } }));
      } else {
        if (!/^0x[0-9a-fA-F]{130}$/.test(suppliedSignature)) throw new Error('Expected an ECDSA signature');
        const signature = suppliedSignature as Hex;
        if (!same(await recoverTypedDataAddress({ ...typed, signature }), evaluator)) throw new Error('Evaluator signature mismatch');
        const data = encodeFunctionData({ abi: escrowAbi, functionName: 'finalize', args: [report.verdict, signature] });
        if (live) await client.call({ account: evaluator, to: escrow, data });
        console.log(serialize({ chainId, to: escrow, value: '0', data, reportHash: report.verdict.reportHash }));
      }
    }
  }
} finally { db.close(); }
