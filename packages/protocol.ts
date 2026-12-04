import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { encodeFunctionData, keccak256, type Abi, type Address, type Hex } from 'viem';

export type Artifact = {
  abi: Abi;
  bytecode: { object: Hex };
  deployedBytecode: { object: Hex; immutableReferences?: Record<string, { start: number; length: number }[]> };
};

export function artifact(name: string): Artifact {
  return JSON.parse(readFileSync(new URL('../out/' + name + '.sol/' + name + '.json', import.meta.url), 'utf8'));
}

export const factoryAbi = artifact('BountyFactory').abi;
export const escrowAbi = artifact('BountyEscrow').abi;
export const tokenAbi = artifact('USDCmock').abi;
export const sha = (bytes: string | Uint8Array): Hex => ('0x' + createHash('sha256').update(bytes).digest('hex')) as Hex;
export const lower = (address: string) => address.toLowerCase() as Address;
export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type BountyConfig = {
  draftId: Hex; rulesHash: Hex; creator: Address; attestor: Address; evaluator: Address;
  reward: bigint; submitUntil: bigint; finalizeUntil: bigint;
};

export const openingData = (config: BountyConfig) =>
  encodeFunctionData({ abi: factoryAbi, functionName: 'createFunded', args: [config] });

export function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item);
}
export const calldataDigest = (data: Hex) => keccak256(data);

export const domain = (chainId: number, verifyingContract: Address) => ({
  name: 'Agent Island Bounty', version: '1', chainId, verifyingContract,
});

export const entryTypes = { EntryPermit: [
  { name: 'wallet', type: 'address' }, { name: 'identityHash', type: 'bytes32' },
  { name: 'sourceHash', type: 'bytes32' }, { name: 'revision', type: 'uint64' },
  { name: 'deadline', type: 'uint64' },
] } as const;
export const verdictTypes = { Verdict: [
  { name: 'rulesHash', type: 'bytes32' }, { name: 'winner', type: 'address' },
  { name: 'revision', type: 'uint64' }, { name: 'sourceHash', type: 'bytes32' },
  { name: 'reportHash', type: 'bytes32' },
] } as const;
