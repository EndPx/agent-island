import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BasicFactory, assertInnerSuccess } from '@bloxchain/sdk';
import {
  createPublicClient, createTestClient, createWalletClient, encodeFunctionData, http, keccak256,
  toBytes, toFunctionSelector, type Abi, type Address, type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { artifact, tokenAbi } from '../packages/protocol.ts';
import { guardedAccountAbi } from '../packages/governance.ts';
import { allowanceSignature, unsignedPolicy } from '../packages/policy.ts';

export const localAccount = (addressIndex: number) =>
  mnemonicToAccount('test test test test test test test test test test test junk', { addressIndex });

type PublishedArtifact = {
  abi: Abi; bytecode: Hex; linkReferences: Record<string, Record<string, { start: number; length: number }[]>>;
};

export async function setupGovernedAnvil() {
  const url = process.env.ANVIL_GOVERNANCE_RPC_URL ?? 'http://127.0.0.1:18546';
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(url)) throw new Error('Use the local governance Anvil instance.');
  const transport = http(url);
  const owner = localAccount(0);
  const proposer = localAccount(1);
  const reviewer = localAccount(2);
  const broadcaster = localAccount(3);
  const recovery = localAccount(4);
  const attestor = localAccount(5);
  const evaluator = localAccount(6);
  const participant = localAccount(7);
  const client = createPublicClient({ chain: foundry, transport });
  const tester = createTestClient({ chain: foundry, transport, mode: 'anvil' });
  const wallet = createWalletClient({ account: owner, chain: foundry, transport });
  assert.equal(await client.getChainId(), 31337);

  const libraries: Record<string, Address> = {};
  const deploy = async (abi: Abi, bytecode: Hex, args: unknown[] = []) => {
    const hash = await wallet.deployContract({ abi, bytecode, args });
    const receipt = await client.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, 'success');
    assert.ok(receipt.contractAddress);
    return receipt.contractAddress;
  };
  async function sponsor(name: string, args: unknown[] = []) {
    const build: PublishedArtifact = JSON.parse(readFileSync('node_modules/@bloxchain/contracts/artifacts/' + name + '.json', 'utf8'));
    let code: string = build.bytecode;
    for (const imports of Object.values(build.linkReferences)) {
      for (const [lib, refs] of Object.entries(imports)) {
        assert.ok(libraries[lib], 'Missing official library ' + lib);
        for (const { start, length } of refs) {
          const index = 2 + start * 2;
          code = code.slice(0, index) + libraries[lib].slice(2) + code.slice(index + length * 2);
        }
      }
    }
    return deploy(build.abi, code as Hex, args);
  }
  for (const name of ['EngineBlox', 'RuntimeRBACDefinitions', 'GuardControllerDefinitions', 'SecureOwnableDefinitions']) {
    libraries[name] = await sponsor(name);
  }
  const template = await sponsor('BasicAccount');
  const basicFactory = await sponsor('BasicFactory', [template]);
  const minter = new BasicFactory(client, wallet, basicFactory, foundry, 100_000_000n);
  const minted = await minter.cloneBlox({
    initialOwner: owner.address, broadcaster: broadcaster.address, recovery: recovery.address, timeLockPeriodSec: 86_400n,
  }, { from: owner.address });
  const mintReceipt = await minted.wait();
  assert.equal(mintReceipt.status, 'success');
  const mintedAddress = minter.cloneAddressFromReceipt(mintReceipt);
  assert.ok(mintedAddress);
  const treasury: Address = mintedAddress;
  assert.equal(await client.readContract({ address: treasury, abi: guardedAccountAbi, functionName: 'getTimeLockPeriodSec' }), 86_400n);
  const tokenBuild = artifact('USDCmock');
  const token = await deploy(tokenBuild.abi, tokenBuild.bytecode.object, [treasury, 1_500_000_001n]);
  const factoryBuild = artifact('BountyFactory');
  const factory = await deploy(factoryBuild.abi, factoryBuild.bytecode.object, [token, treasury]);
  const fromBlock = await client.getBlockNumber({ cacheTime: 0 });

  const send = async (account: ReturnType<typeof localAccount>, to: Address, data: Hex, gas = 5_000_000n) => {
    const txHash = await wallet.sendTransaction({ account, to, data, gas });
    return client.waitForTransactionReceipt({ hash: txHash });
  };
  const accountCall = (functionName: string, args: unknown[]) =>
    encodeFunctionData({ abi: guardedAccountAbi, functionName, args });
  const hashLabel = (name: string) => keccak256(toBytes(name));
  async function setupBatch(stage: 'guard' | 'role') {
    const now = (await client.getBlock()).timestamp;
    const { handler, signer, payload } = await unsignedPolicy({
      client, treasury, owner: owner.address, proposer: proposer.address, reviewer: reviewer.address, token, factory,
      guardDefinitions: libraries.GuardControllerDefinitions, roleDefinitions: libraries.RuntimeRBACDefinitions,
    }, stage, now + 300n);
    const signed = await signer.createSignedMetaTransactionWithSignature(payload, await owner.sign({ hash: payload.message }));
    const receipt = await send(broadcaster, treasury, accountCall(handler, [signed]), 9_000_000n);
    assert.equal(receipt.status, 'success', handler);
    assertInnerSuccess(receipt, { address: treasury });
    return receipt.transactionHash;
  }
  const guardTx = await setupBatch('guard');
  const rolesTx = await setupBatch('role');
  const allowance = toFunctionSelector(allowanceSignature);
  const approvalCall = encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [factory, 1_500_000_001n] });
  const requestAllowance = await send(owner, treasury, accountCall('executeWithTimeLock',
    [token, 0n, allowance, '0x' + approvalCall.slice(10), 500_000n, hashLabel('AGENT_ISLAND_ALLOWANCE')]));
  assert.equal(requestAllowance.status, 'success', 'allowance request');
  const { governanceEvents, operation } = await import('../packages/governance.ts');
  const allowanceId = governanceEvents(requestAllowance, treasury).find(event => event.args.status === 1)?.args.txId;
  assert.ok(allowanceId !== undefined);
  const pending = await operation(client, treasury, allowanceId, owner.address);
  await tester.setNextBlockTimestamp({ timestamp: pending.releaseTime });
  const approveAllowance = await send(reviewer, treasury, accountCall('approveTimeLockExecution', [allowanceId]));
  assert.equal(approveAllowance.status, 'success', 'allowance approval');
  assertInnerSuccess(approveAllowance, { address: treasury });
  const granted = await client.readContract({ address: token, abi: tokenAbi, functionName: 'allowance', args: [treasury, factory] });
  assert.equal(granted, 1_500_000_001n);

  return {
    client, tester, send, accountCall, owner, proposer, reviewer, attestor, evaluator, participant,
    basicFactory, treasury, factory, token, fromBlock,
    setup: { mint: mintReceipt.transactionHash, guardTx, rolesTx, requestAllowance: requestAllowance.transactionHash,
      approveAllowance: approveAllowance.transactionHash, mintGas: mintReceipt.gasUsed },
  };
}
