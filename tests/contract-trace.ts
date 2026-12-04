import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import {
  createPublicClient, createTestClient, createWalletClient, encodeFunctionData, http, parseEventLogs,
  type Abi, type Address, type Hex, type TransactionReceipt,
} from 'viem';
import { foundry } from 'viem/chains';
import { mnemonicToAccount } from 'viem/accounts';
import { artifact, domain, entryTypes, escrowAbi, factoryAbi, openingData, serialize, sha, tokenAbi, verdictTypes } from '../packages/protocol.ts';
import type { BountyConfig } from '../packages/protocol.ts';

const rpc = process.env.ANVIL_RPC_URL ?? 'http://127.0.0.1:18545';
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(rpc)) throw new Error('Use a local Anvil URL.');
const transport = http(rpc);
const client = createPublicClient({ chain: foundry, transport });
const wallet = createWalletClient({ chain: foundry, transport });
const test = createTestClient({ mode: 'anvil', chain: foundry, transport });
assert.equal(await client.getChainId(), 31337);
const [owner, winner, outsider] = await wallet.getAddresses();
const attestor = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 3 });
const evaluator = mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex: 4 });

const trace: Record<string, unknown> = {};
async function record(label: string, hash: Hex, status: TransactionReceipt['status'] = 'success') {
  const receipt = await client.waitForTransactionReceipt({ hash });
  assert.equal(receipt.status, status, label);
  trace[label] = { hash, status, block: receipt.blockNumber, blockHash: receipt.blockHash, gas: receipt.gasUsed };
  return receipt;
}
async function deploy(name: string, args: unknown[] = []) {
  const build = artifact(name);
  const hash = await wallet.deployContract({ abi: build.abi, bytecode: build.bytecode.object, args, account: owner });
  const result = await record('deploy' + name, hash);
  assert.ok(result.contractAddress);
  return result.contractAddress;
}
const treasury = await deploy('TreasuryFixture');
const token = await deploy('USDCmock', [treasury, 1_500_000_001n]);
const factory = await deploy('BountyFactory', [token, treasury]);
const fixture = artifact('TreasuryFixture').abi;
const forward = (label: string, target: Address, data: Hex, status?: TransactionReceipt['status']) =>
  write(label, treasury, fixture, 'forward', [target, data], owner, status);
async function write(label: string, address: Address, abi: Abi, functionName: string, args: unknown[],
    account = owner, status?: TransactionReceipt['status']) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, account, gas: 3_000_000n });
  return record(label, hash, status);
}

const balance = (address: Address) => client.readContract({ address: token, abi: tokenAbi, functionName: 'balanceOf', args: [address] });
const child = (draft: Hex) => client.readContract({ address: factory, abi: factoryAbi, functionName: 'childOf', args: [draft] }) as Promise<Address>;
const latest = (await client.getBlock()).timestamp;
const configuration = (draft: string, reward: bigint, delay: number): BountyConfig => ({
  draftId: sha(draft), rulesHash: sha('domain test rules'), creator: owner, attestor: attestor.address,
  evaluator: evaluator.address, reward, submitUntil: latest + BigInt(delay), finalizeUntil: latest + 5000n,
});

const configs = [configuration('A', 1_000_000_000n, 1000), configuration('B', 500_000_000n, 2000), configuration('C', 1n, 2000)];
const approve = (label: string, amount: bigint) =>
  forward(label, token, encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [factory, amount] }));

await write('unauthorizedDirect', factory, factoryAbi, 'createFunded', [configs[0]], outsider, 'reverted');
await approve('approveTooLittle', configs[0].reward - 1n);
await forward('insufficientAllowance', factory, openingData(configs[0]), 'reverted');
assert.equal(await child(configs[0].draftId), '0x' + '0'.repeat(40));
assert.equal(await balance(treasury), 1_500_000_001n);
await approve('boundedAllowance', 1_500_000_001n);
const rounds: Address[] = [];
for (const [index, config] of configs.entries()) {
  const result = await forward('open' + 'ABC'[index], factory, openingData(config));
  const addr = await child(config.draftId);
  assert.equal(await balance(addr), config.reward);
  assert.equal(parseEventLogs({ abi: factoryAbi, eventName: 'BountyCreated', logs: result.logs }).length, 1);
  rounds.push(addr);
}
const [a, b, c] = rounds;
assert.notEqual(a, b);
const source1 = sha('solution one');
const source2 = sha('revised solution');
const submit = async (label: string, index: number, revision: bigint, sourceHash: Hex) => {
  const addr = rounds[index];
  const message = { wallet: winner, identityHash: sha('local ENS snapshot'), sourceHash, revision, deadline: configs[index].submitUntil };
  const signature = await attestor.signTypedData({ domain: domain(31337, addr), types: entryTypes, primaryType: 'EntryPermit', message });
  return write(label, addr, escrowAbi, 'submit', [message, signature], winner);
};
await submit('aInitial', 0, 1n, source1);
await submit('bInitial', 1, 1n, source1);
await submit('aFinalRevision', 0, 2n, source2);
await test.setNextBlockTimestamp({ timestamp: configs[0].submitUntil });
const verdict = { rulesHash: configs[0].rulesHash, winner, revision: 2n, sourceHash: source2, reportHash: sha('local report A') };
const sign = (addr: Address, message = verdict) =>
  evaluator.signTypedData({ domain: domain(31337, addr), types: verdictTypes, primaryType: 'Verdict', message });
const signatureA = await sign(a);
const payA = await write('payA', a, escrowAbi, 'finalize', [verdict, signatureA], outsider);
await write('payAAgain', a, escrowAbi, 'finalize', [verdict, signatureA], outsider, 'reverted');
assert.equal(await balance(winner), 1_000_000_000n);
assert.equal(await balance(b), 500_000_000n);
const bRevision = await submit('bRevisionAfterAPayout', 1, 2n, source2);
assert.ok(bRevision.blockNumber > payA.blockNumber);
await test.setNextBlockTimestamp({ timestamp: configs[1].submitUntil });
await write('validAVerdictInB', b, escrowAbi, 'finalize', [verdict, signatureA], outsider, 'reverted');
assert.equal(await balance(b), 500_000_000n);
const stale = { ...verdict, revision: 1n, sourceHash: source1 };
await write('staleBVerdict', b, escrowAbi, 'finalize', [stale, await sign(b, stale)], outsider, 'reverted');
const verdictB = { ...verdict, reportHash: sha('local report B') };
await write('payB', b, escrowAbi, 'finalize', [verdictB, await sign(b, verdictB)], outsider);
assert.equal(await balance(winner), 1_500_000_000n);
await test.setNextBlockTimestamp({ timestamp: configs[2].finalizeUntil });
await write('refundC', c, escrowAbi, 'refund', [], outsider);
assert.equal(await balance(treasury), 1n);
assert.equal(await balance(c), 0n);
assert.equal(await balance(outsider), 0n);
await write('refundCAgain', c, escrowAbi, 'refund', [], outsider, 'reverted');
await test.mine({ blocks: 2 });
const result = { evidence: 'PASS_LOCAL', chainId: 31337, governance: 'TreasuryFixture', treasury, token, factory,
  a, b, c, winner, createFromBlock: (trace.openA as { block: bigint }).block, trace };
await mkdir('.agent-island-data', { recursive: true });
await writeFile('.agent-island-data/anvil-trace.json', serialize(result) + '\n');
console.log('PASS_LOCAL application transaction trace written to .agent-island-data/anvil-trace.json');
