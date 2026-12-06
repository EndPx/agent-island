import { buildMetaTxTypedData, resolveProtocolVersion, TxAction } from '@bloxchain/sdk';
import { decodeFunctionData, recoverTypedDataAddress, type Address, type Hex, type PublicClient, type TransactionReceipt } from 'viem';
import { assertOperation, governanceEvents, guardedAccountAbi, operation, requestOpening } from './governance.ts';
import { same } from './protocol.ts';

export type OpeningProof = {
  chainId: number; treasury: Address; factory: Address; reviewer: Address; broadcaster?: Address;
  requester: Address; requestHash: Hex; operationId: bigint; calldata: Hex; directReady: boolean;
};

export async function verifyOpeningApproval(client: PublicClient, receipt: TransactionReceipt, proof: OpeningProof) {
  const { chainId, treasury, factory, reviewer, broadcaster, requester, requestHash, operationId, calldata } = proof;
  if (!receipt.to || !same(receipt.to, treasury) || receipt.status !== 'success' || same(reviewer, requester)) return false;
  const [request, requestReceipt, approval] = await Promise.all([
    client.getTransaction({ hash: requestHash }), client.getTransactionReceipt({ hash: requestHash }),
    client.getTransaction({ hash: receipt.transactionHash }),
  ]);
  if (requestReceipt.blockNumber > receipt.blockNumber ||
      (requestReceipt.blockNumber === receipt.blockNumber && requestReceipt.transactionIndex >= receipt.transactionIndex) ||
      requestReceipt.status !== 'success' || !request.to || !same(request.to, treasury) ||
      !same(request.from, requester) || !same(request.input, requestOpening(factory, calldata, chainId)) ||
      !approval.to || !same(approval.to, treasury) || !same(approval.from, receipt.from) ||
      !approval.blockHash || !same(approval.blockHash, receipt.blockHash)) return false;

  const selector = calldata.slice(0, 10);
  const matching = (event: ReturnType<typeof governanceEvents>[number], status: number) =>
    event.args.txId === operationId && event.args.status === status && same(event.args.target, factory) &&
    same(event.args.requester, requester) && same(event.args.functionHash, selector);
  if (governanceEvents(requestReceipt, treasury).filter(event => matching(event, 1)).length !== 1 ||
      governanceEvents(receipt, treasury).filter(event => matching(event, 5)).length !== 1) return false;

  const requestBlock = await client.getBlock({ blockNumber: requestReceipt.blockNumber });
  if (!same(requestBlock.hash, requestReceipt.blockHash)) return false;
  const record = await operation(client, treasury, operationId, reviewer, receipt.blockNumber);
  if (record.status !== 5) return false;
  try {
    assertOperation(record, requester, factory, calldata, chainId);
    const decoded = decodeFunctionData({ abi: guardedAccountAbi, data: approval.input });
    if (decoded.functionName === 'approveTimeLockExecution') {
      return proof.directReady && same(approval.from, reviewer) && decoded.args?.[0] === operationId;
    }
    if (decoded.functionName !== 'approveTimeLockExecutionWithMetaTx' || !broadcaster ||
        !same(approval.from, broadcaster) || same(broadcaster, requester)) return false;
    const meta = decoded.args?.[0] as Parameters<typeof buildMetaTxTypedData>[0];
    if (meta.txRecord.txId !== operationId || meta.txRecord.releaseTime !== record.releaseTime ||
        Number(meta.txRecord.status) !== 1 || BigInt(meta.params.chainId) !== BigInt(chainId) ||
        Number(meta.params.action) !== TxAction.SIGN_META_APPROVE ||
        !same(meta.params.handlerContract, treasury) || !same(meta.params.handlerSelector, approval.input.slice(0, 10)) ||
        !same(meta.params.signer, reviewer)) return false;
    assertOperation({ ...record, params: meta.txRecord.params }, requester, factory, calldata, chainId);
    const version = await resolveProtocolVersion(client, treasury);
    const typed = buildMetaTxTypedData(meta, treasury, chainId, version);
    return same(await recoverTypedDataAddress({ ...typed, signature: meta.signature }), reviewer);
  } catch {
    return false;
  }
}
