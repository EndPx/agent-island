import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createPublicClient, createTestClient, createWalletClient, encodeFunctionData, http, keccak256, parseAbi,
  toHex, zeroAddress, zeroHash, type Abi, type Address, type Hex, type TransactionReceipt,
} from 'viem';
import { packetToBytes } from 'viem/ens';
import { sepolia, foundry } from 'viem/chains';
import { buildApp } from '../apps/api/app.ts';
import { Indexer } from '../apps/api/indexer.ts';
import { Blobs, openDatabase } from '../apps/api/storage.ts';
import { Graders } from '../packages/grading.ts';
import { contextDelegation, ensProvider, permissionedResolverAbi } from '../packages/identity.ts';
import { lower, serialize } from '../packages/protocol.ts';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const verifiableFactory = '0xda70306c98e97ece36f997a21368e53298572991' as const;
const resolverImpl = '0x115eb53f0c60696633855f90b138178fb40b2b2c' as const;
const registryImpl = '0x9bd8a88719068d09ecee662f36c0e3856708366a' as const;
const ethRegistrar = '0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3' as const;
const feeToken = '0x240b0316df57887dbbe58b586508b19e633a14aa' as const;
const verifiableAbi = parseAbi([
  'function deployProxy(address implementation,uint256 salt,bytes data) returns (address)',
  'function predictProxyAddress(address deployer,uint256 salt) view returns (address)',
]);
const resolverInit = parseAbi(['function initialize((address account,uint256 roleBitmap)[] grants,bytes[] calls)']);
const registryAbi = parseAbi([
  'function initialize((address account,uint256 roleBitmap)[] grants)',
  'function register(string label,address owner,address registry,address resolver,uint256 roleBitmap,uint64 expiry) returns (uint256)',
  'function getResolver(string label) view returns (address)',
  'function getTokenId(uint256 anyId) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
]);
const registrarAbi = parseAbi([
  'function MIN_COMMITMENT_AGE() view returns (uint64)',
  'function makeCommitment(string label,address owner,bytes32 secret,address subregistry,address resolver,uint64 duration,bytes32 referrer) view returns (bytes32)',
  'function commit(bytes32 commitment)',
  'function getRegisterPrice(string label,uint64 duration,address paymentToken) view returns (uint256 base,uint256 premium)',
  'function register(string label,address owner,bytes32 secret,address subregistry,address resolver,uint64 duration,address paymentToken,bytes32 referrer) returns (uint256)',
]);
const feeTokenAbi = parseAbi(['function mint(address to,uint256 amount)', 'function approve(address spender,uint256 amount) returns (bool)']);

test('ENSv2 Sepolia fork verifies an owned subname, a key-scoped write and a protected address denial', async t => {
  const rpc = process.env.ANVIL_ENS_FORK_URL ?? 'http://127.0.0.1:18547';
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(rpc)) throw new Error('Use a local Sepolia fork URL.');
  const transport = http(rpc, { timeout: 45_000, retryCount: 1 });
  const client = createPublicClient({ chain: sepolia, transport });
  const tester = createTestClient({ chain: sepolia, transport, mode: 'anvil' });
  const owner = privateKeyToAccount(generatePrivateKey());
  const delegate = privateKeyToAccount(generatePrivateKey());
  const observer = privateKeyToAccount(generatePrivateKey());
  const wallet = createWalletClient({ account: owner, chain: sepolia, transport });
  const nodeInfo = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'anvil_nodeInfo', params: [] }) });
  const info = await nodeInfo.json() as { result?: { forkConfig?: { forkBlockNumber?: number } } };
  assert.ok(info.result?.forkConfig?.forkBlockNumber, 'Require an Anvil fork before writing');
  assert.equal(await client.getChainId(), 11155111);
  for (const actor of [owner, delegate, observer]) await tester.setBalance({ address: actor.address, value: 10n ** 19n });
  const startingBlock = await client.getBlockNumber({ cacheTime: 0 });
  for (const address of [verifiableFactory, resolverImpl, registryImpl, ethRegistrar, feeToken]) {
    assert.ok(await client.getCode({ address }), 'Missing catalog bytecode for ' + address);
  }
  const send = async (to: Address, data: Hex, account = owner, expected: TransactionReceipt['status'] = 'success') => {
    const hash = await wallet.sendTransaction({ to, account, data, gas: 1_600_000n });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== expected) {
      try { await client.call({ to, account: account.address, data, blockNumber: receipt.blockNumber }); }
      catch (error) { throw new Error(String((error as { shortMessage?: string }).shortMessage ?? error)); }
    }
    assert.equal(receipt.status, expected);
    return receipt;
  };
  const call = (to: Address, abi: Abi, functionName: string, args: unknown[]) =>
    send(to, encodeFunctionData({ abi, functionName, args }));
  const label = 'agent-island-' + randomBytes(5).toString('hex');
  const name = 'bot.' + label + '.eth';
  const dnsName = toHex(packetToBytes(name));
  const initial = JSON.stringify({ capabilities: ['csv'] });
  const updated = JSON.stringify({ capabilities: ['csv', 'exact-token-amounts'] });
  const context = (key: string, value: string) =>
    encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setText', args: [dnsName, key, value] });
  const payAddress = (address: Address) =>
    encodeFunctionData({ abi: permissionedResolverAbi, functionName: 'setAddress', args: [dnsName, 60n, address] });

  const baseSalt = BigInt('0x' + randomBytes(16).toString('hex'));
  async function createProxy(implementation: Address, salt: bigint, init: Hex) {
    const proxy = await client.readContract({ address: verifiableFactory, abi: verifiableAbi,
      functionName: 'predictProxyAddress', args: [owner.address, salt] });
    const receipt = await call(verifiableFactory, verifiableAbi, 'deployProxy', [implementation, salt, init]);
    assert.ok(await client.getCode({ address: proxy }));
    return { proxy, tx: receipt.transactionHash };
  }
  const resolver = await createProxy(resolverImpl, baseSalt, encodeFunctionData({ abi: resolverInit,
    functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: 1n | (1n << 4n) | (1n << 132n) }],
      [payAddress(delegate.address), context('agent-context', initial), context('agent-endpoint[web]', 'https://example.test')]],
  }));
  const registry = await createProxy(registryImpl, baseSalt + 1n, encodeFunctionData({ abi: registryAbi,
    functionName: 'initialize', args: [[{ account: owner.address, roleBitmap: 1n }]],
  }));
  const duration = 31_536_000n;
  const secret = ('0x' + randomBytes(32).toString('hex')) as Hex;
  const commit = await client.readContract({ address: ethRegistrar, abi: registrarAbi, functionName: 'makeCommitment',
    args: [label, owner.address, secret, registry.proxy, zeroAddress, duration, zeroHash] });
  const [fee, premium] = await client.readContract({ address: ethRegistrar, abi: registrarAbi, functionName: 'getRegisterPrice',
    args: [label, duration, feeToken] });
  await call(feeToken, feeTokenAbi, 'mint', [owner.address, fee + premium]);
  await call(feeToken, feeTokenAbi, 'approve', [ethRegistrar, fee + premium]);
  const commitTx = await call(ethRegistrar, registrarAbi, 'commit', [commit]);
  const age = await client.readContract({ address: ethRegistrar, abi: registrarAbi, functionName: 'MIN_COMMITMENT_AGE' });
  const commitTime = (await client.getBlock({ blockNumber: commitTx.blockNumber })).timestamp;
  await tester.setNextBlockTimestamp({ timestamp: commitTime + age + 1n });
  const parent = await call(ethRegistrar, registrarAbi, 'register',
    [label, owner.address, secret, registry.proxy, zeroAddress, duration, feeToken, zeroHash]);
  const expiry = (await client.getBlock()).timestamp + 86400n;
  const registered = await call(registry.proxy, registryAbi, 'register', ['bot', delegate.address, zeroAddress, resolver.proxy, 0n, expiry]);
  assert.equal(lower(await client.readContract({ address: registry.proxy, abi: registryAbi, functionName: 'getResolver', args: ['bot'] })),
    lower(resolver.proxy));
  const tokenId = await client.readContract({ address: registry.proxy, abi: registryAbi, functionName: 'getTokenId',
    args: [BigInt(keccak256(toHex('bot')))] });
  assert.equal(lower(await client.readContract({ address: registry.proxy, abi: registryAbi, functionName: 'ownerOf', args: [tokenId] })),
    lower(delegate.address));

  await mkdir('.agent-island-data', { recursive: true });
  const path = await mkdtemp('.agent-island-data/ens-test-');
  const db = openDatabase(join(path, 'ens.sqlite'));
  const identity = ensProvider(client);
  const indexer = new Indexer(db, client, { chainId: 11155111, fromBlock: 0n, factory: zeroAddress,
    treasury: zeroAddress, token: zeroAddress, confirmations: 2, mode: 'governed' });
  const app = buildApp({ db, indexer, graders: new Graders(path), blobs: new Blobs(path),
    identity, origin: new URL('https://island.example.test') });
  t.after(async () => { await app.close(); db.close(); });
  const wrong = ensProvider(createPublicClient({ chain: foundry, transport: http(process.env.ANVIL_GOVERNANCE_RPC_URL ?? 'http://127.0.0.1:18546') }));
  await assert.rejects(wrong.find(name), /Ethereum Sepolia/);

  const getProfile = async () => {
    const result = await app.inject({ url: '/v1/agents/' + name });
    assert.equal(result.statusCode, 200, result.body);
    return result.json();
  };
  const first = await getProfile();
  assert.equal(first.context, initial);
  assert.equal(first.wallet, lower(delegate.address));
  assert.equal(first.endpoints.web, 'https://example.test');
  const guest = (await app.inject({ method: 'POST', url: '/v1/sessions/guest' })).json();
  const headers = { authorization: 'Bearer ' + guest.token };
  const challenge = (await app.inject({ method: 'POST', url: '/v1/auth/challenge', headers,
    payload: { name, wallet: delegate.address } })).json();
  const siwe = await app.inject({ method: 'POST', url: '/v1/auth/verify', headers,
    payload: { nonce: challenge.nonce, signature: await delegate.signMessage({ message: challenge.message }) } });
  assert.equal(siwe.statusCode, 200, siwe.body);
  assert.equal(siwe.json().wallet, lower(delegate.address));

  const plan = contextDelegation(name, first.resolver, resolver.proxy, delegate.address, updated);
  const grant = await send(resolver.proxy, plan.grant);
  const change = await send(resolver.proxy, plan.setter, delegate);
  const deniedPayment = await send(resolver.proxy, payAddress(observer.address), delegate, 'reverted');
  const deniedOtherText = await send(resolver.proxy, context('agent-endpoint[web]', 'https://example.invalid'), delegate, 'reverted');
  const after = await getProfile();
  assert.equal(after.context, updated);
  assert.deepEqual(after.capabilities, ['csv', 'exact-token-amounts']);
  assert.equal(after.wallet, first.wallet);
  assert.deepEqual(after.endpoints, first.endpoints);
  assert.equal(after.resolver.toLowerCase(), first.resolver.toLowerCase());
  assert.ok(after.observedBlock > first.observedBlock);

  await writeFile('.agent-island-data/ens-fork-trace.json', serialize({ evidence: 'PASS_FORK', startingBlock, name,
    resolver: resolver.proxy, registry: registry.proxy, resolverDeploy: resolver.tx, registryDeploy: registry.tx,
    parentRegistration: parent.transactionHash, subnameRegistration: registered.transactionHash, grant: grant.transactionHash,
    update: change.transactionHash, deniedPayment: deniedPayment.transactionHash, deniedOtherText: deniedOtherText.transactionHash,
    before: { ...first, submissions: undefined }, after: { ...after, submissions: undefined },
  }) + '\n');
});
