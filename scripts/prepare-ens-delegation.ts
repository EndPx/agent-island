import { readFile } from 'node:fs/promises';
import { createPublicClient, getAddress, http, zeroAddress } from 'viem';
import { sepolia } from 'viem/chains';
import { contextDelegation, ensProvider, validName } from '../packages/identity.ts';
import { same, serialize } from '../packages/protocol.ts';

const [name, dedicatedResolver, agent, owner, contextFile] = process.argv.slice(2);
if (!name || !dedicatedResolver || !agent || !owner || !contextFile || !process.env.ENS_SEPOLIA_RPC_URL ||
    process.env.CONFIRM_DEDICATED_RESOLVER !== '1') {
  throw new Error('Provide the owned subname, its dedicated resolver, agent wallet, resolver admin, and context file. Confirm the resolver is dedicated.');
}
const wallet = getAddress(agent), admin = getAddress(owner);
if (same(wallet, admin) || same(wallet, zeroAddress)) throw new Error('Use distinct nonzero agent and resolver admin addresses');
const client = createPublicClient({ chain: sepolia, transport: http(process.env.ENS_SEPOLIA_RPC_URL) });
const find = ensProvider(client);
const normalized = validName(name);
const [record, parent] = await Promise.all([
  find.find(normalized), find.find(normalized.split('.').slice(1).join('.')),
]);
if (!record?.resolver || !same(record.wallet, wallet) || (parent?.resolver && same(record.resolver, parent.resolver))) {
  throw new Error('The name must forward-resolve to the agent through a dedicated resolver rather than its parent resolver');
}
const plan = contextDelegation(normalized, record.resolver, getAddress(dedicatedResolver), wallet, await readFile(contextFile, 'utf8'));
await client.call({ account: admin, to: plan.resolver, data: plan.grant });
console.log(serialize({ chainId: 11155111, name: plan.name,
  grant: { from: admin, to: plan.resolver, value: '0', data: plan.grant },
  update: { from: wallet, to: plan.resolver, value: '0', data: plan.setter },
}));
