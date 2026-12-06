import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createPublicClient, http, type Address } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { buildApp } from '../apps/api/app.ts';
import { Indexer } from '../apps/api/indexer.ts';
import { Blobs, now, openDatabase } from '../apps/api/storage.ts';
import { Graders } from '../packages/grading.ts';
import type { IdentityProvider } from '../packages/identity.ts';
import { lower, sha } from '../packages/protocol.ts';

test('PASS_LOCAL: scoped signed onboarding, persisted outfit, dock visit, and expiry', async () => {
  await mkdir('.agent-island-data', { recursive: true });
  const directory = await mkdtemp('.agent-island-data/onboarding-fixture-');
  const path = join(directory, 'onboarding.sqlite');
  const original = new DatabaseSync(path);
  original.exec(await readFile(new URL('../apps/api/migrations/001_competition.sql', import.meta.url), 'utf8'));
  original.exec("INSERT INTO sessions (id, token_hash, expires_at) VALUES ('pre-existing', 'test', 10); PRAGMA user_version=1");
  original.close();

  const account = privateKeyToAccount(generatePrivateKey());
  const other = privateKeyToAccount(generatePrivateKey());
  const wallet = lower(account.address);
  const name = 'courier.example.eth';
  const invite = randomBytes(32).toString('base64url');
  const origin = new URL('https://viewer.example.com');
  const escrow: Address = '0x0000000000000000000000000000000000000044';
  const deal = 'csv-dialect-detective';
  const appearance = { body: 'female', outfit: 'field-overalls', hat: 'knit-beanie', accessory: 'canvas-satchel', accent: 'sunset' };
  let resolvedWallet = wallet;
  const identity: IdentityProvider = {
    chainId: sepolia.id,
    async find(input) {
      if (input !== name && input !== 'other.example.eth') return null;
      return { name: input, chainId: sepolia.id, wallet: input === name ? resolvedWallet : other.address,
        resolver: null, source: 'local-fixture', observedAt: now(), observedBlock: 5, context: null, endpoints: {} };
    },
  };
  const cfg = {
    chainId: sepolia.id, fromBlock: 0n, confirmations: 2, mode: 'governed' as const,
    factory: '0x0000000000000000000000000000000000000001' as Address,
    token: '0x0000000000000000000000000000000000000002' as Address,
    treasury: '0x0000000000000000000000000000000000000003' as Address,
  };
  const client = createPublicClient({ chain: sepolia, transport: http('http://127.0.0.1:1', { retryCount: 0 }) });
  const open = (enabled = true) => {
    const db = openDatabase(path);
    const app = buildApp({ db, indexer: new Indexer(db, client, cfg), identity, origin, graders: new Graders(directory),
      blobs: new Blobs(directory), onboarding: enabled ? { wallet, inviteHash: sha(invite) } : undefined });
    return { app, db };
  };
  let { app, db } = open();
  const prefix = '/v1/onboarding';
  const invited = { 'x-agent-island-invite': invite };
  const body = { island: 'main' };
  try {
    assert.equal(db.prepare("SELECT audience FROM sessions WHERE id='pre-existing'").get()?.audience, 'market');
    assert.equal((await app.inject('/v1/config')).json().submissionMode, 'disabled-awaiting-isolation');
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/sessions/guest' })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/presence', headers: invited, payload: body })).statusCode, 401);
    assert.deepEqual((await app.inject('/v1/island')).json().visitors, []);
    const guest = await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers: invited });
    assert.equal(guest.statusCode, 201);
    const guestHeaders = { ...invited, authorization: 'Bearer ' + guest.json().token };
    assert.equal((await app.inject({ method: 'PUT', url: prefix + '/appearance', headers: guestHeaders, payload: appearance })).statusCode, 403);
    const challenge = (ens: string, address: string) => app.inject({
      method: 'POST', url: prefix + '/auth/challenge', headers: guestHeaders, payload: { name: ens, wallet: address },
    });
    assert.equal((await challenge(name, other.address)).json().code, 'tester-wallet-not-approved');
    const verify = async (ens: string, signer = account) => {
      const response = await challenge(ens, wallet);
      assert.equal(response.statusCode, 200);
      const { message, nonce } = response.json();
      assert.match(message, /viewer\.example\.com wants you to sign in/);
      assert.match(message, /Chain ID: 11155111/);
      const signature = await signer.signMessage({ message });
      return app.inject({ method: 'POST', url: prefix + '/auth/verify', headers: guestHeaders, payload: { nonce, signature } });
    };
    assert.equal((await verify(name, other)).json().code, 'signer-mismatch');
    assert.equal((await verify('other.example.eth')).json().code, 'forward-resolution-mismatch');
    const verified = await verify(name);
    assert.equal(verified.statusCode, 200);
    const { identityHash } = verified.json();
    const headers = { ...invited, authorization: 'Bearer ' + verified.json().token };
    const put = (payload: object) => app.inject({ method: 'PUT', url: prefix + '/appearance', headers, payload });
    const arrive = (payload: object) => app.inject({ method: 'POST', url: prefix + '/presence', headers, payload });
    assert.equal((await app.inject({ method: 'POST', url: '/v1/drafts', headers, payload: {} })).statusCode, 401);
    assert.equal((await arrive(body)).json().code, 'appearance-required');
    assert.equal((await put({ ...appearance, wallet: other.address })).statusCode, 400);
    assert.equal((await put({ ...appearance, accent: 'invalid' })).statusCode, 400);
    const saved = await put(appearance);
    assert.equal(saved.statusCode, 200);
    assert.deepEqual(saved.json().appearance, appearance);
    const main = await arrive(body);
    assert.equal(main.statusCode, 201);
    assert.deepEqual((await app.inject('/v1/island')).json().visitors, [main.json()]);

    db.prepare('INSERT INTO drafts VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(sepolia.id, sha('draft'), identityHash, deal, sha('pkg'), sha('public'), sha('rules'), '{}', '0x', sha('config'), now());
    db.prepare('INSERT INTO bounties VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(sepolia.id, escrow, sha('draft'), sha('rules'), wallet, cfg.token, cfg.treasury, '1000000000',
        String(now() + 60), String(now() + 120), sha('open'), 1, null);
    const visit = await arrive({ island: 'bounty', escrow });
    assert.equal(visit.statusCode, 201);
    assert.deepEqual((await app.inject('/v1/island')).json().visitors, []);
    assert.deepEqual((await app.inject('/v1/bounties/' + escrow)).json().visitors, [visit.json()]);
    assert.deepEqual((await app.inject('/v1/bounties/' + escrow + '/entries')).json(), []);
    await app.close();
    db.close();
    ({ app, db } = open());
    assert.deepEqual((await app.inject({ url: prefix + '/profile', headers })).json().appearance, appearance);
    assert.deepEqual((await app.inject('/v1/bounties/' + escrow)).json().visitors, [visit.json()]);
    resolvedWallet = lower(other.address);
    assert.equal((await arrive(body)).json().code, 'forward-resolution-mismatch');
    db.prepare('UPDATE agent_presence SET expires_at=?').run(now() - 1);
    assert.deepEqual((await app.inject('/v1/bounties/' + escrow)).json().visitors, []);
    await app.close();
    db.close();
    ({ app, db } = open(false));
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers: invited })).json().code, 'onboarding-disabled');
  } finally {
    await app.close();
    db.close();
  }
});
