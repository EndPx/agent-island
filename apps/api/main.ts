import { resolve } from 'node:path';
import { createPublicClient, getAddress, http, type Address, type Hex } from 'viem';
import { foundry, sepolia } from 'viem/chains';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import { Graders, isLoopbackAnvil } from '../../packages/grading.ts';
import { requireHostPreflight } from '../../packages/host-preflight.ts';
import { officialLineage } from '../../packages/governance.ts';
import { ensProvider } from '../../packages/identity.ts';
import { artifact, domain, entryTypes, factoryAbi, same, tokenAbi, type Artifact } from '../../packages/protocol.ts';
import { buildApp } from './app.ts';
import { Indexer } from './indexer.ts';
import { Blobs, openDatabase } from './storage.ts';

const envAddress = z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform(value => getAddress(value));
const settings = z.object({
  RPC_URL: z.url(), ENS_SEPOLIA_RPC_URL: z.url(), CHAIN_ID: z.enum(['31337', '11155111']),
  START_BLOCK: z.string().regex(/^[0-9]+$/).transform(BigInt), FACTORY: envAddress, TOKEN: envAddress,
  TREASURY: envAddress, PROPOSER: envAddress.optional(), EVALUATOR: envAddress.optional(), BROADCASTER: envAddress.optional(), REVIEWER: envAddress.optional(), ATTESTOR: envAddress.optional(),
  API_ORIGIN: z.url(), GRADER_ROOT: z.string().min(1), DB_PATH: z.string().default('.agent-island-data/market.sqlite'),
  BLOB_PATH: z.string().default('.agent-island-data/blobs'), PORT: z.coerce.number().int().min(1024).max(65535).default(3000),
  INDEXER_MODE: z.enum(['governed', 'anvil-fixture']).default('governed'),
  LOCAL_G02: z.literal('1').optional(), SEPOLIA_SUBMISSIONS: z.literal('1').optional(),
  G02_HOST_PREFLIGHT: z.string().optional(), SEPOLIA_ESCROW: envAddress.optional(),
  ONBOARDING_WALLET: envAddress.optional(),
  ONBOARDING_INVITE_HASH: z.string().regex(/^0x[0-9a-f]{64}$/).transform(value => value as Hex).optional(),
  SEPOLIA_ATTESTOR_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform(value => value as Hex).optional(),
  LOCAL_ATTESTOR_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/).transform(value => value as Hex).optional(),
}).parse(process.env);
const chain = settings.CHAIN_ID === '31337' ? foundry : sepolia;
const localKey = settings.LOCAL_ATTESTOR_KEY;
const sepoliaSubmissions = settings.SEPOLIA_SUBMISSIONS === '1';
const onboarding = settings.ONBOARDING_WALLET && settings.ONBOARDING_INVITE_HASH ?
  { wallet: settings.ONBOARDING_WALLET, inviteHash: settings.ONBOARDING_INVITE_HASH } : undefined;
if (Boolean(settings.ONBOARDING_WALLET) !== Boolean(settings.ONBOARDING_INVITE_HASH) ||
    (onboarding && (chain.id !== 11155111 || sepoliaSubmissions))) {
  throw new Error('Onboarding requires both tester settings and Sepolia submissions disabled');
}
if ((localKey || settings.LOCAL_G02) && (chain.id !== 31337 || !isLoopbackAnvil(settings.RPC_URL))) {
  throw new Error('A local attestor is permitted only on loopback Anvil');
}
if (settings.SEPOLIA_ATTESTOR_KEY && !sepoliaSubmissions) throw new Error('Sepolia attestor requires explicit operator activation');
if (sepoliaSubmissions) {
  if (chain.id !== 11155111 || settings.INDEXER_MODE !== 'governed' || !settings.SEPOLIA_ATTESTOR_KEY ||
      !settings.SEPOLIA_ESCROW || !settings.ATTESTOR || !settings.EVALUATOR || same(settings.ATTESTOR, settings.EVALUATOR)) {
    throw new Error('Sepolia activation requires governed mode and separate Attestor and Evaluator wallets');
  }
  await requireHostPreflight(settings.G02_HOST_PREFLIGHT);
}
const attestorKey = localKey ?? settings.SEPOLIA_ATTESTOR_KEY;
const localAttestor = attestorKey ? privateKeyToAccount(attestorKey) : undefined;
if (localAttestor && settings.ATTESTOR && !same(localAttestor.address, settings.ATTESTOR)) {
  throw new Error('Configured attestor does not match the local signer');
}
const client = createPublicClient({ chain, transport: http(settings.RPC_URL, { timeout: 10_000, retryCount: 1 }) });
const identity = ensProvider(createPublicClient({ chain: sepolia, transport: http(settings.ENS_SEPOLIA_RPC_URL, { timeout: 10_000, retryCount: 1 }) }));
const origin = new URL(settings.API_ORIGIN);
if (!['http:', 'https:'].includes(origin.protocol) || origin.pathname !== '/' ||
    origin.search || origin.hash || origin.username || origin.password || (chain.id === 11155111 && origin.protocol !== 'https:')) {
  throw new Error('API_ORIGIN must be the intended application origin with HTTPS on Sepolia');
}
if (await client.getChainId() !== chain.id) throw new Error('RPC network does not match CHAIN_ID');

function checkRuntime(code: Hex | undefined, build: Artifact, label: string) {
  if (!code || code.length !== build.deployedBytecode.object.length) throw new Error(label + ' bytecode length mismatch');
  let masked = code.toLowerCase();
  for (const refs of Object.values(build.deployedBytecode.immutableReferences ?? {})) {
    for (const { start, length } of refs) {
      const offset = 2 + start * 2;
      masked = masked.slice(0, offset) + '0'.repeat(length * 2) + masked.slice(offset + length * 2);
    }
  }
  if (!same(masked, build.deployedBytecode.object)) throw new Error(label + ' runtime bytecode mismatch');
}
const { FACTORY: factory, TOKEN: token, TREASURY: treasury } = settings;
checkRuntime(await client.getCode({ address: token }), artifact('USDCmock'), 'Token');
checkRuntime(await client.getCode({ address: factory }), artifact('BountyFactory'), 'App factory');
const factoryAddress = (method: string) => client.readContract({ address: factory, abi: factoryAbi, functionName: method }) as Promise<Address>;
if (!same(await factoryAddress('token'), token) || !same(await factoryAddress('treasury'), treasury) ||
    await client.readContract({ address: token, abi: tokenAbi, functionName: 'decimals' }) !== 6) {
  throw new Error('Application deployment configuration mismatch');
}
if (chain.id === 11155111) await officialLineage(client, treasury);

const db = openDatabase(resolve(settings.DB_PATH));
const indexer = new Indexer(db, client, { chainId: chain.id, fromBlock: settings.START_BLOCK,
  factory, treasury, token, confirmations: 2, mode: settings.INDEXER_MODE, reviewer: settings.REVIEWER, broadcaster: settings.BROADCASTER });
const app = buildApp({ db, indexer, blobs: new Blobs(settings.BLOB_PATH), graders: new Graders(settings.GRADER_ROOT, settings.LOCAL_G02 === '1'),
  identity, origin, treasuryRequester: settings.PROPOSER, evaluator: settings.EVALUATOR, reviewer: settings.REVIEWER, attestor: localAttestor?.address ?? settings.ATTESTOR,
  onboarding,
  sepoliaEscrow: sepoliaSubmissions ? settings.SEPOLIA_ESCROW : undefined,
  issueLocalPermit: localAttestor ? (escrow, permit) => localAttestor.signTypedData({
    domain: domain(chain.id, escrow), types: entryTypes, primaryType: 'EntryPermit', message: permit,
  }) : undefined });
await indexer.sync();
const interval = setInterval(() => void indexer.sync().catch(error => console.error('Indexer sync failed:', error.message)), 3000);
await app.listen({ host: '127.0.0.1', port: settings.PORT });
const close = async () => {
  clearInterval(interval);
  await app.close();
  await indexer.sync().catch(() => undefined);
  db.close();
};
process.once('SIGTERM', () => void close());
process.once('SIGINT', () => void close());
