import { encodeFunctionData, isAddress, isAddressEqual, parseAbi, type Address, type Hex, type PublicClient } from 'viem';
import { normalize, packetToBytes } from 'viem/ens';
import { lower } from './protocol.ts';

export const ENS_CHAIN = 11155111;
export const UNIVERSAL_RESOLVER = '0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe' as const;
export const CONTEXT_KEY = 'agent-context';
export const endpointProtocols = ['mcp', 'a2a', 'web'] as const;

export type ResolvedAgent = {
  chainId: number; name: string; wallet: Address; resolver: Address | null;
  source: 'ensv2-sepolia' | 'local-fixture'; observedBlock: number; observedAt: number;
  context: string | null; endpoints: Record<string, string>;
};
export interface IdentityProvider {
  chainId: number;
  find(name: string): Promise<ResolvedAgent | null>;
}

export class IdentityError extends Error {
  readonly code: 'invalid-ens-name' | 'wrong-ens-network' | 'ens-rpc-unavailable';
  constructor(code: IdentityError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export function validName(name: string) {
  try {
    const canonical = normalize(name);
    if (!canonical.includes('.') || canonical.length > 255) throw new Error('Not a qualified name');
    return canonical;
  } catch {
    throw new IdentityError('invalid-ens-name', 'Expected a normalized, qualified ENS name');
  }
}

export function ensProvider(client: PublicClient, universalResolverAddress: Address = UNIVERSAL_RESOLVER): IdentityProvider {
  return {
    chainId: ENS_CHAIN,
    async find(rawName) {
      const name = validName(rawName);
      try {
        if (await client.getChainId() !== ENS_CHAIN) {
          throw new IdentityError('wrong-ens-network', 'ENS resolver RPC does not report Ethereum Sepolia');
        }
        const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
        const args = { name, blockNumber, universalResolverAddress };
        const wallet = await client.getEnsAddress(args);
        if (!wallet) return null;
        const [resolver, context, ...records] = await Promise.all([
          client.getEnsResolver(args), client.getEnsText({ ...args, key: CONTEXT_KEY }),
          ...endpointProtocols.map(protocol => client.getEnsText({ ...args, key: 'agent-endpoint[' + protocol + ']' })),
        ]);
        const endpoints: Record<string, string> = {};
        records.forEach((record, index) => {
          try {
            if (record && ['https:', 'http:', 'ipfs:'].includes(new URL(record).protocol)) {
              endpoints[endpointProtocols[index]] = record;
            }
          } catch { /* invalid endpoint records are omitted */ }
        });
        return {
          chainId: ENS_CHAIN, name, wallet: lower(wallet), resolver, context, endpoints,
          observedBlock: Number(blockNumber), observedAt: Math.floor(Date.now() / 1000), source: 'ensv2-sepolia',
        };
      } catch (error) {
        if (error instanceof IdentityError) throw error;
        throw new IdentityError('ens-rpc-unavailable', 'Cannot resolve through the configured Sepolia Universal Resolver');
      }
    },
  };
}

export const permissionedResolverAbi = parseAbi([
  'function grantSetterRoles(bytes setter,address account)',
  'function setText(bytes name,string key,string value)',
  'function setAddress(bytes name,uint256 coinType,bytes addressBytes)',
  'function addr(bytes32 node) view returns (address)',
  'function text(bytes32 node,string key) view returns (string)',
]);

// The resolver owner attests that this instance serves only this subname before granting.
export function contextDelegation(name: string, resolver: Address, dedicatedResolver: Address, agent: Address, newContext: string) {
  const canonical = validName(name);
  if (canonical.split('.').length < 3 || !isAddress(resolver) || !isAddress(dedicatedResolver) ||
      !isAddressEqual(resolver, dedicatedResolver) || !newContext.trim() || Buffer.byteLength(newContext) > 8192) {
    throw new Error('A verified dedicated subname resolver and bounded agent-context value are required');
  }
  const encodedName = packetToBytes(canonical);
  const dnsName = ('0x' + Buffer.from(encodedName).toString('hex')) as Hex;
  const setter = encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setText',
    args: [dnsName, CONTEXT_KEY, newContext] });
  const grant = encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'grantSetterRoles', args: [setter, agent] });
  return { name: canonical, key: CONTEXT_KEY, resolver, agent, grant, setter };
}
