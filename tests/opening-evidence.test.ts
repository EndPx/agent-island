import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMetaTxTypedData, TxAction } from '@bloxchain/sdk';
import { encodeEventTopics, encodeAbiParameters, encodeFunctionData, getAbiItem, toFunctionSelector, type Hex, type PublicClient, type TransactionReceipt } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ENGINE_BLOX_EVENTS_ABI } from '@bloxchain/sdk';
import { guardedAccountAbi, openOperation, openGas, requestOpening } from '../packages/governance.ts';
import { verifyOpeningApproval } from '../packages/opening-evidence.ts';

test('opening evidence binds canonical request, completed inner event, and meta reviewer to the broadcaster', async () => {
  const addr = (digit: string) => ('0x' + digit.repeat(40)) as Hex;
  const hash = (digit: string) => ('0x' + digit.repeat(64)) as Hex;
  const treasury = addr('1'), factory = addr('2'), requester = addr('3'), broadcaster = addr('4');
  const reviewer = privateKeyToAccount(hash('5'));
  const other = privateKeyToAccount(hash('6'));
  const id = 9n, requestHash = hash('7'), approvalHash = hash('8');
  const calldata = '0x75813b7400' as const;
  const params = { requester, target: factory, value: 0n, gasLimit: openGas, operationType: openOperation,
    executionSelector: calldata.slice(0, 10) as Hex, executionParams: '0x00' as Hex };
  const makeLog = (status: number) => ({
    address: treasury, logIndex: 0,
    topics: encodeEventTopics({ abi: ENGINE_BLOX_EVENTS_ABI, eventName: 'TransactionEvent',
      args: { txId: id, functionHash: params.executionSelector, requester } }),
    data: encodeAbiParameters([{ type: 'uint8' }, { type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }],
      [status, factory, openOperation, hash('0')]),
  });
  const request = { hash: requestHash, to: treasury, from: requester, input: requestOpening(factory, calldata) };
  const canonical = { ...request, transactionHash: requestHash, blockHash: hash('a'), blockNumber: 10n, transactionIndex: 0,
    status: 'success', logs: [makeLog(1)] };
  const base = { transactionHash: approvalHash, to: treasury, from: broadcaster, blockHash: hash('b'),
    blockNumber: 11n, transactionIndex: 0, status: 'success', logs: [makeLog(5)] };
  const metaFn = 'approveTimeLockExecutionWithMetaTx';
  const handler = toFunctionSelector(getAbiItem({ abi: guardedAccountAbi, name: metaFn }) as Parameters<typeof toFunctionSelector>[0]);
  const record = { txId: id, releaseTime: 40n, status: 1, params, message: hash('0'), resultHash: hash('0'),
    payment: { recipient: addr('0'), nativeTokenAmount: 0n, erc20TokenAddress: addr('0'), erc20TokenAmount: 0n } };
  const meta = { txRecord: record, params: { chainId: 31337n, nonce: 0n, handlerContract: treasury,
    handlerSelector: handler, action: TxAction.SIGN_META_APPROVE, deadline: 90n, maxGasPrice: 0n, signer: reviewer.address },
    message: hash('0'), signature: '0x', data: '0x' } as Parameters<typeof buildMetaTxTypedData>[0];
  const typed = buildMetaTxTypedData(meta, treasury, 31337, '1.1.0');
  const signed = await reviewer.signTypedData(typed);
  let approval = { ...base, input: encodeFunctionData({ abi: guardedAccountAbi, functionName: metaFn, args: [{ ...meta, signature: signed }] }) };
  let completion = 5;
  const client = {
    getTransaction: async ({ hash }: { hash: Hex }) => hash === requestHash ? request : approval,
    getBlock: async () => ({ hash: canonical.blockHash }),
    getTransactionReceipt: async () => canonical,
    readContract: async ({ functionName }: { functionName: string }) => functionName === 'protocolVersion' ? '1.1.0' : { ...record, status: completion },
  } as unknown as PublicClient;
  const proof = { chainId: 31337, treasury, factory, requester, reviewer: reviewer.address,
    broadcaster, requestHash, operationId: id, calldata, directReady: false };
  const verify = (receipt = base) => verifyOpeningApproval(client, receipt as unknown as TransactionReceipt, proof);
  assert.equal(await verify(), true);
  assert.equal(await verify({ ...base, logs: [makeLog(6)] }), false);
  completion = 6;
  assert.equal(await verify(), false);
  completion = 5;
  assert.equal(await verify({ ...base, from: addr('f') }), false);
  const original = approval;
  const unknown = { ...meta, signature: await other.signTypedData(typed) };
  approval = { ...base, input: encodeFunctionData({ abi: guardedAccountAbi, functionName: metaFn, args: [unknown] }) };
  assert.equal(await verify(), false);
  const changed = { ...meta, txRecord: { ...meta.txRecord, params: { ...meta.txRecord.params, executionParams: '0x01' as Hex } } };
  approval = { ...base, input: encodeFunctionData({ abi: guardedAccountAbi, functionName: metaFn, args: [
    { ...changed, signature: await reviewer.signTypedData(buildMetaTxTypedData(changed, treasury, 31337, '1.1.0')) },
  ] }) };
  assert.equal(await verify(), false);
  approval = original;
  assert.equal(await verify(), true);
});
