import catalog from '@bloxchain/contracts/official-deployed-addresses.json' with { type: 'json' };
import accountAbi from '@bloxchain/contracts/abi/BasicAccount.abi.json' with { type: 'json' };
import factoryAbi from '@bloxchain/contracts/abi/BasicFactory.abi.json' with { type: 'json' };
import {
  ENGINE_BLOX_EVENTS_ABI, TxAction, getOfficialBasicMint, resolveOfficialNetwork, basicFactorySendGasLimit,
} from '@bloxchain/sdk';
import {
  concatHex, encodeFunctionData, keccak256, parseEventLogs, toBytes, toFunctionSelector, type Abi, type Address,
  type Hex, type PublicClient, type TransactionReceipt,
} from 'viem';
import { same } from './protocol.ts';

export const guardedAccountAbi = accountAbi as Abi;
export const catalogNetwork = resolveOfficialNetwork(catalog as Parameters<typeof resolveOfficialNetwork>[0], 11155111);
export const officialFactory = getOfficialBasicMint(catalogNetwork).factory;
export const officialMintGas = basicFactorySendGasLimit(catalogNetwork);

export const openOperation = keccak256(toBytes('AGENT_ISLAND_OPEN'));
export const openGas = 2_000_000n;
export const openingGas = (chainId: number) => chainId === 11155111 ? 12_000_000n : openGas;
export type Operation = {
  txId: bigint; releaseTime: bigint; status: number;
  params: { requester: Address; target: Address; value: bigint; gasLimit: bigint; operationType: Hex;
    executionSelector: Hex; executionParams: Hex };
};

export function requestOpening(factory: Address, data: Hex, chainId = 31337) {
  return encodeFunctionData({ abi: guardedAccountAbi, functionName: 'executeWithTimeLock',
    args: [factory, 0n, data.slice(0, 10), '0x' + data.slice(10), openingGas(chainId), openOperation] });
}

export async function officialLineage(client: PublicClient, account: Address) {
  if (await client.getChainId() !== 11155111) throw new Error('Expected Ethereum Sepolia for catalog verification');
  const [factoryCode, accountCode] = await Promise.all([
    client.getCode({ address: officialFactory }), client.getCode({ address: account }),
  ]);
  if (!factoryCode || !accountCode || !await client.readContract({
    address: officialFactory, abi: factoryAbi as Abi, functionName: 'isClone', args: [account],
  })) throw new Error('The governed Account is outside official BasicFactory lineage');
}

export function governanceEvents(receipt: TransactionReceipt, account: Address) {
  return parseEventLogs({ abi: ENGINE_BLOX_EVENTS_ABI, eventName: 'TransactionEvent',
    logs: receipt.logs.filter(log => same(log.address, account)) });
}

export async function operation(client: PublicClient, account: Address, id: bigint, accountReader: Address, blockNumber?: bigint) {
  return client.readContract({ address: account, abi: guardedAccountAbi, functionName: 'getTransaction',
    args: [id], account: accountReader, blockNumber }) as Promise<Operation>;
}

export function assertOperation(record: Operation, proposer: Address, factory: Address, data: Hex, chainId = 31337) {
  const p = record.params;
  if (!same(p.target, factory) || !same(p.requester, proposer) || p.value !== 0n ||
      p.gasLimit !== openingGas(chainId) || p.operationType !== openOperation ||
      !same(concatHex([p.executionSelector, p.executionParams]), data)) {
    throw new Error('Request does not match the exact reviewed operation');
  }
}

type Permission = { functionSelector: Hex; grantedActionsBitmap: number; handlerForSelectors: Hex[] };
export async function assertSeparation(client: PublicClient, account: Address, selector: Hex, proposer: Address, reviewer: Address) {
  if (same(proposer, reviewer)) throw new Error('Proposer and reviewer must be different principals');
  async function permissions(wallet: Address) {
    const roles = await client.readContract({ address: account, abi: guardedAccountAbi,
      functionName: 'getWalletRoles', args: [wallet], account: reviewer }) as Hex[];
    const grants = (await Promise.all(roles.map(role => client.readContract({ address: account, abi: guardedAccountAbi,
      functionName: 'getActiveRolePermissions', args: [role], account: reviewer }) as Promise<Permission[]>))).flat();
    return grants;
  }
  const [p, r] = await Promise.all([permissions(proposer), permissions(reviewer)]);
  const bitsFor = (grants: Permission[], target: Hex) => grants.filter(grant => same(grant.functionSelector, target))
    .reduce((bits, grant) => bits | grant.grantedActionsBitmap, 0);
  const requestHandler = toFunctionSelector('executeWithTimeLock(address,uint256,bytes4,bytes,uint256,bytes32)');
  const approveHandler = toFunctionSelector('approveTimeLockExecution(uint256)');
  const mask = (...actions: TxAction[]) => actions.reduce<number>((value, action) => value | (1 << action), 0);
  const request = mask(TxAction.EXECUTE_TIME_DELAY_REQUEST);
  const approve = mask(TxAction.EXECUTE_TIME_DELAY_APPROVE);
  const bypass = mask(TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.SIGN_META_APPROVE,
    TxAction.EXECUTE_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_APPROVE);
  if (!(bitsFor(p, selector) & bitsFor(p, requestHandler) & request) ||
      (bitsFor(p, selector) & approve) !== 0 || (bitsFor(p, approveHandler) & approve) !== 0 ||
      p.some(grant => (grant.grantedActionsBitmap & bypass) !== 0) ||
      !(bitsFor(r, selector) & bitsFor(r, approveHandler) & approve)) {
    throw new Error('Account permissions do not enforce separate request and approval');
  }
}

export async function approvalData(client: PublicClient, account: Address, id: bigint, reviewer: Address) {
  await client.simulateContract({ address: account, abi: guardedAccountAbi, functionName: 'approveTimeLockExecution',
    args: [id], account: reviewer });
  return encodeFunctionData({ abi: guardedAccountAbi, functionName: 'approveTimeLockExecution', args: [id] });
}
