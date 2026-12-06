import {
  GuardConfigActionType, MetaTransactionBuilder, MetaTransactionSigner, RoleConfigActionType, TxAction,
  createBitmapFromActions, encodeAddFunctionToRole, encodeAddTargetToWhitelist, encodeAddWallet,
  encodeCreateRole, encodeRegisterFunction, guardConfigBatchExecutionParams, roleConfigBatchExecutionParams,
} from '@bloxchain/sdk';
import { getAbiItem, keccak256, toBytes, toFunctionSelector, type Address, type Hex, type PublicClient } from 'viem';
import { guardedAccountAbi } from './governance.ts';
import { lower } from './protocol.ts';

export const openingSignature = 'createFunded((bytes32,bytes32,address,address,address,uint256,uint64,uint64))';
export const allowanceSignature = 'approve(address,uint256)';
export const timelockHandlers = {
  request: toFunctionSelector('executeWithTimeLock(address,uint256,bytes4,bytes,uint256,bytes32)'),
  approve: toFunctionSelector('approveTimeLockExecution(uint256)'),
  cancel: toFunctionSelector('cancelTimeLockExecution(uint256)'),
};

type Setup = { client: PublicClient; treasury: Address; owner: Address; proposer: Address; reviewer: Address;
  token: Address; factory: Address; guardDefinitions: Address; roleDefinitions: Address };

export function governancePolicy(settings: Setup, kind: 'guard' | 'role', executionGasLimit = 5_000_000n) {
  const { client, treasury, owner, proposer, reviewer, token, factory, guardDefinitions, roleDefinitions } = settings;
  if (new Set([owner, proposer, reviewer].map(lower)).size !== 3) throw new Error('Owner, proposer and reviewer must be distinct');
  const opening = toFunctionSelector(openingSignature);
  const allowance = toFunctionSelector(allowanceSignature);
  const actions = [TxAction.EXECUTE_TIME_DELAY_REQUEST, TxAction.EXECUTE_TIME_DELAY_APPROVE, TxAction.EXECUTE_TIME_DELAY_CANCEL];
  const operations = [[openingSignature, opening, 'AGENT_ISLAND_OPEN', factory],
    [allowanceSignature, allowance, 'AGENT_ISLAND_ALLOWANCE', token]] as const;
  const roles = [
    ['ISLAND_PROPOSER', proposer, [[opening, [actions[0]]], [timelockHandlers.request, [actions[0]]]]],
    ['ISLAND_REVIEWER', reviewer, [[opening, [actions[1], actions[2]]], [allowance, [actions[1]]],
      [timelockHandlers.approve, [actions[1]]], [timelockHandlers.cancel, [actions[2]]]]],
    ['ISLAND_ALLOWANCE', owner, [[allowance, [actions[0]]]]],
  ] as const;
  const hashLabel = (label: string) => keccak256(toBytes(label));
  const batch = kind === 'guard' ? {
    handler: 'guardConfigBatchRequestAndApprove', executor: 'executeGuardConfigBatch', operation: 'CONTROLLER_CONFIG_BATCH',
    bytes: guardConfigBatchExecutionParams(client, guardDefinitions, operations.flatMap(
      ([signature, selector, label, target]) => [
        { actionType: GuardConfigActionType.REGISTER_FUNCTION,
          data: encodeRegisterFunction(client, guardDefinitions, signature, label, actions) },
        { actionType: GuardConfigActionType.ADD_TARGET_TO_WHITELIST,
          data: encodeAddTargetToWhitelist(client, guardDefinitions, selector, target) },
      ],
    )),
  } : {
    handler: 'roleConfigBatchRequestAndApprove', executor: 'executeRoleConfigBatch', operation: 'ROLE_CONFIG_BATCH',
    bytes: roleConfigBatchExecutionParams(client, roleDefinitions, roles.flatMap(
      ([label, actor, permissions]) => [
        { actionType: RoleConfigActionType.CREATE_ROLE, data: encodeCreateRole(client, roleDefinitions, label, 1n) },
        { actionType: RoleConfigActionType.ADD_WALLET, data: encodeAddWallet(client, roleDefinitions, hashLabel(label), actor) },
        ...permissions.map(([selector, bits]) => ({
          actionType: RoleConfigActionType.ADD_FUNCTION_TO_ROLE,
          data: encodeAddFunctionToRole(client, roleDefinitions, hashLabel(label), {
            functionSelector: selector, grantedActionsBitmap: Number(createBitmapFromActions([...bits])),
          }),
        })),
      ],
    )),
  };
  const selector = (name: string) => toFunctionSelector(getAbiItem({ abi: guardedAccountAbi, name }) as Parameters<typeof toFunctionSelector>[0]);
  const execution = MetaTransactionBuilder.createTxParams(owner, treasury, 0n,
    executionGasLimit, hashLabel(batch.operation), selector(batch.executor), batch.bytes);
  return { handler: batch.handler, handlerSelector: selector(batch.handler), execution };
}

export async function unsignedPolicy(settings: Setup, kind: 'guard' | 'role', deadline: bigint, executionGasLimit?: bigint) {
  const { client, treasury, owner } = settings;
  const chain = client.chain;
  if (!chain) throw new Error('Governance setup requires a configured chain');
  const batch = governancePolicy(settings, kind, executionGasLimit);
  const args = MetaTransactionBuilder.createMetaTxParams(treasury, batch.handlerSelector,
    TxAction.SIGN_META_REQUEST_AND_APPROVE, deadline, 0n, owner, BigInt(chain.id));
  const signer = new MetaTransactionSigner(client, undefined, treasury, chain);
  const payload = await signer.createUnsignedMetaTransactionForNew(batch.execution, args);
  return { handler: batch.handler, signer, payload };
}
