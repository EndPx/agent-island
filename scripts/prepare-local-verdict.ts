import { createPublicClient, encodeFunctionData, getAddress, hashTypedData, http, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import { foundry } from 'viem/chains';
import { Indexer } from '../apps/api/indexer.ts';
import { isolatedReport } from '../apps/api/results.ts';
import { Blobs, openDatabase } from '../apps/api/storage.ts';
import { Graders } from '../packages/grading.ts';
import { domain, escrowAbi, same, serialize, verdictTypes } from '../packages/protocol.ts';

const [escrowInput, suppliedSignature] = process.argv.slice(2);
const rpc = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:18545';
if (!escrowInput || !process.env.DB_PATH || !process.env.GRADER_ROOT || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(rpc)) {
  throw new Error('Set DB_PATH, GRADER_ROOT and a local ANVIL_RPC_URL. Pass the escrow and optionally an evaluator signature.');
}
const escrow = getAddress(escrowInput);
const client = createPublicClient({ chain: foundry, transport: http(rpc) });
const chainId = await client.getChainId();
if (chainId !== 31337) throw new Error('Trusted report preparation requires local Anvil');
const db = openDatabase(process.env.DB_PATH);
try {
  const mount = db.prepare('SELECT * FROM chain_mounts WHERE chain_id=?').get(chainId) as
    { factory: Address; token: Address; treasury: Address } | undefined;
  if (!mount) throw new Error('Index the funded round first');
  const indexer = new Indexer(db, client, { ...mount, chainId, fromBlock: 0n, mode: 'governed', confirmations: 2 });
    const blobs = new Blobs(process.env.BLOB_PATH ?? '.agent-island-data/blobs');
  const report = await isolatedReport(db, indexer, new Graders(process.env.GRADER_ROOT, true), blobs, escrow);
  if (!report.verdict) {
    console.log(serialize({ ...report.summary, verdict: null }));
  } else {
    const typed = { domain: domain(chainId, escrow), types: verdictTypes, primaryType: 'Verdict', message: report.verdict } as const;
    const evaluator = await client.readContract({ address: escrow, abi: escrowAbi, functionName: 'evaluator' }) as Address;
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
      console.log(serialize({ chainId, to: escrow, value: '0', data, reportHash: report.verdict.reportHash }));
    }
  }
} finally { db.close(); }
