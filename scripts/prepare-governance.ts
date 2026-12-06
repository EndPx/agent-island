import { createPublicClient, encodeFunctionData, http, type Address, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { z } from 'zod';
import { guardedAccountAbi, officialLineage } from '../packages/governance.ts';
import { unsignedPolicy } from '../packages/policy.ts';
import { factoryAbi, same, serialize } from '../packages/protocol.ts';

const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(address => address as Address);
const config = z.object({
  SEPOLIA_RPC_URL: z.url(),
  GOVERNED_ACCOUNT: addr, GOVERNED_OWNER: addr, PROPOSER: addr, REVIEWER: addr, USDCMOCK: addr, BOUNTY_FACTORY: addr,
  BROADCASTER: addr,
}).parse(process.env);
const [stage, deadlineString, suppliedSignature] = process.argv.slice(2);
if (stage !== 'guard' && stage !== 'role') throw new Error('Usage: prepare-governance.ts guard|role [absolute deadline] [signature]');
const client = createPublicClient({ chain: sepolia, transport: http(config.SEPOLIA_RPC_URL, { timeout: 10_000 }) });
const treasury = config.GOVERNED_ACCOUNT;
await officialLineage(client, treasury);
const owner = await client.readContract({ address: treasury, abi: guardedAccountAbi, functionName: 'owner' }) as Address;
const appTreasury = await client.readContract({ address: config.BOUNTY_FACTORY, abi: factoryAbi, functionName: 'treasury' }) as Address;
const appToken = await client.readContract({ address: config.BOUNTY_FACTORY, abi: factoryAbi, functionName: 'token' }) as Address;
if (!same(owner, config.GOVERNED_OWNER) || !same(appTreasury, treasury) || !same(appToken, config.USDCMOCK)) {
  throw new Error('Configured account owner, application treasury or token differs from live state');
}
const now = (await client.getBlock()).timestamp;
const deadline = deadlineString ? BigInt(deadlineString) : now + 1800n;
if (deadline <= now || deadline > now + 3600n) throw new Error('Use an unexpired deadline within one hour of chain time');
const { handler, signer, payload } = await unsignedPolicy({ client, treasury, owner,
  proposer: config.PROPOSER, reviewer: config.REVIEWER, token: config.USDCMOCK, factory: config.BOUNTY_FACTORY,
  guardDefinitions: '0xc3978841885f8c6f7b408b7264c63842d66d0b2c',
  roleDefinitions: '0xebf95ea80e5a5576f49b1458babbe5694e01c895',
}, stage, deadline, stage === 'role' ? 12_000_000n : undefined);
if (suppliedSignature) {
  const signature = z.string().regex(/^0x[0-9a-fA-F]{130}$/).parse(suppliedSignature) as Hex;
  const signed = await signer.createSignedMetaTransactionWithSignature(payload, signature);
  await client.simulateContract({ address: treasury, abi: guardedAccountAbi, functionName: handler, args: [signed], account: config.BROADCASTER });
  const data = encodeFunctionData({ abi: guardedAccountAbi, functionName: handler, args: [signed] });
  console.log(serialize({ chainId: 11155111, to: treasury, from: config.BROADCASTER, value: '0', deadline, data }));
} else {
  console.log(serialize({ chainId: 11155111, to: treasury, deadline, typedData: await signer.buildTypedData(payload) }));
}
