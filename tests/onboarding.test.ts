import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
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
import { Graders, packages, type PackageName } from '../packages/grading.ts';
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
  const secondInvite = randomBytes(32).toString('base64url');
  const origin = new URL('https://viewer.example.com');
  const ingress = new URL('https://agents.example.com');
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
  let hostReady = true;
  const chainTime = now();
  const escrowB: Address = '0x0000000000000000000000000000000000000055';
  const liveEscrows = new Map<string, { draft: string; rules: string; cutoff: number }>();
  Object.defineProperty(client, 'getBlock', { value: async () => ({ number: 80n, timestamp: BigInt(chainTime) }) });
  Object.defineProperty(client, 'readContract', { value: async ({ address, functionName, args }: {
    address: Address; functionName: string; args?: string[];
  }) => {
    if (functionName === 'childOf') return [...liveEscrows].find(([, data]) => data.draft === args?.[0])?.[0];
    const data = liveEscrows.get(address);
    if (!data) throw new Error('Unexpected test escrow');
    return { state: 0, attestor: other.address, evaluator: '0x0000000000000000000000000000000000000057',
      rulesHash: data.rules, submitUntil: BigInt(data.cutoff), entries: [0n, sha('empty'), sha('empty')],
    }[functionName];
  } });
  class FixtureGraders extends Graders {
    override async metadata(name: PackageName) {
      return { packageDigest: packages[name].manifest, publicDigest: sha('public'), cases: [] };
    }
  }
  const open = (enabled = true, openEnrollment = false) => {
    const db = openDatabase(path);
    const app = buildApp({ db, indexer: new Indexer(db, client, cfg), identity, origin,
      graders: openEnrollment ? new FixtureGraders(directory) : new Graders(directory),
      blobs: new Blobs(directory), onboardingOrigin: enabled ? ingress : undefined, publicAgents: openEnrollment,
      ...(openEnrollment ? { attestor: other.address, evaluator: '0x0000000000000000000000000000000000000057' as Address,
        validateSubmissionHost: async () => { if (!hostReady) throw new Error('Fixture runner unavailable'); },
        issueLocalPermit: (escrow, permit) => other.signTypedData({ domain: { name: 'Agent Island Bounty', version: '1',
          chainId: 11155111, verifyingContract: escrow }, types: { EntryPermit: [
            { name: 'wallet', type: 'address' }, { name: 'identityHash', type: 'bytes32' }, { name: 'sourceHash', type: 'bytes32' },
            { name: 'revision', type: 'uint64' }, { name: 'deadline', type: 'uint64' },
          ] }, primaryType: 'EntryPermit', message: permit }),
      } : {}),
    });
    return { app, db };
  };
  let { app, db } = open();
  const prefix = '/v1/onboarding';
  const invited = { 'x-agent-island-invite': invite };
  const body = { island: 'main' };
  const registeredWallet = () => db.prepare('SELECT wallet FROM onboarding_invites WHERE invite_hash=?').get(sha(invite))?.wallet;
  try {
    assert.equal(db.prepare("SELECT audience FROM sessions WHERE id='pre-existing'").get()?.audience, 'market');
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 4);
    const config = (await app.inject('/v1/config')).json();
    assert.equal(config.submissionMode, 'disabled-awaiting-isolation');
    assert.equal(config.onboardingUrl, ingress.origin + '/agent/v1/onboarding');
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/sessions/guest' })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers: invited })).statusCode, 401);
    for (const value of [invite, secondInvite]) {
      db.prepare('INSERT INTO onboarding_invites(invite_hash,created_at,expires_at) VALUES(?,?,?)')
        .run(sha(value), now(), now() + 3600);
    }
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/presence', headers: invited, payload: body })).statusCode, 401);
    assert.deepEqual((await app.inject('/v1/island')).json().visitors, []);
    const guest = await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers: invited });
    assert.equal(guest.statusCode, 201);
    const guestHeaders = { ...invited, authorization: 'Bearer ' + guest.json().token };
    assert.equal((await app.inject({ method: 'PUT', url: prefix + '/appearance', headers: guestHeaders, payload: appearance })).statusCode, 403);
    const challenge = (ens: string, address: string) => app.inject({
      method: 'POST', url: prefix + '/auth/challenge', headers: guestHeaders, payload: { name: ens, wallet: address },
    });
    assert.equal((await challenge(name, other.address)).statusCode, 200);
    assert.equal(registeredWallet(), null);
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
    assert.equal((await verify('unregistered.example.eth')).json().code, 'ens-registration-required');
    assert.equal(registeredWallet(), null);
    const verified = await verify(name);
    assert.equal(verified.statusCode, 200);
    const { identityHash } = verified.json();
    assert.equal(registeredWallet(), wallet);
    const anotherGuest = await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers: invited });
    const blocked = await app.inject({ method: 'POST', url: prefix + '/auth/challenge',
      headers: { ...invited, authorization: 'Bearer ' + anotherGuest.json().token },
      payload: { name: 'other.example.eth', wallet: other.address },
    });
    assert.equal(blocked.json().code, 'onboarding-invite-wallet-mismatch');
    const headers = { ...invited, authorization: 'Bearer ' + verified.json().token };
    assert.equal((await app.inject({ url: prefix + '/profile',
      headers: { ...headers, 'x-agent-island-invite': secondInvite } })).statusCode, 401);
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
    db.prepare('UPDATE onboarding_invites SET revoked_at=? WHERE invite_hash=?').run(now(), sha(invite));
    assert.equal((await app.inject({ url: prefix + '/profile', headers })).statusCode, 401);

    resolvedWallet = wallet;
    const attempts = await Promise.all([
      { user: account, ens: name }, { user: other, ens: 'other.example.eth' },
    ].map(async ({ user, ens }) => {
      const headers = { 'x-agent-island-invite': secondInvite };
      const guest = await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers });
      const authorization = 'Bearer ' + guest.json().token;
      const response = await app.inject({ method: 'POST', url: prefix + '/auth/challenge',
        headers: { ...headers, authorization }, payload: { name: ens, wallet: user.address } });
      assert.equal(response.statusCode, 200);
      const { nonce, message } = response.json();
      return { headers: { ...headers, authorization }, nonce, signature: await user.signMessage({ message }) };
    }));
    const results = await Promise.all(attempts.map(({ headers, nonce, signature }) =>
      app.inject({ method: 'POST', url: prefix + '/auth/verify', headers, payload: { nonce, signature } })));
    assert.deepEqual(results.map(result => result.statusCode).sort(), [200, 403]);
    assert.equal(db.prepare('SELECT wallet FROM onboarding_invites WHERE invite_hash=?').get(sha(secondInvite))?.wallet,
      results.find(result => result.statusCode === 200)?.json().wallet);

    await app.close();
    db.close();
    ({ app, db } = open(false));
    assert.equal((await app.inject({ method: 'POST', url: prefix + '/sessions/guest', headers: invited })).json().code, 'onboarding-disabled');
    await app.close();
    db.close();

    ({ app, db } = open(true, true));
    resolvedWallet = wallet;
    const publicConfig = (await app.inject('/v1/config')).json();
    assert.equal(publicConfig.onboardingMode, 'open-siwe');
    assert.equal(publicConfig.submissionMode, 'isolated-sepolia');
    const uninvited = await app.inject({ method: 'POST', url: prefix + '/sessions/guest' });
    assert.equal(uninvited.statusCode, 201);
    const publicGuest = { authorization: 'Bearer ' + uninvited.json().token };
    const prove = await app.inject({ method: 'POST', url: prefix + '/auth/challenge',
      headers: publicGuest, payload: { name, wallet } });
    assert.equal(prove.statusCode, 200);
    const signature = await account.signMessage({ message: prove.json().message });
    const publicVerified = await app.inject({ method: 'POST', url: prefix + '/auth/verify',
      headers: publicGuest, payload: { nonce: prove.json().nonce, signature } });
    assert.equal(publicVerified.statusCode, 200);
    const publicHeaders = { authorization: 'Bearer ' + publicVerified.json().token };
    const send = (path: string, payload: object, more = {}) => app.inject({
      method: 'POST', url: prefix + path, headers: { ...publicHeaders, ...more }, payload,
    });
    const draftRequest = { package: deal, brief: 'Parse the rows and preserve all fields.',
      submitUntil: chainTime + 200000, finalizeUntil: chainTime + 204000 };
    const made = await send('/drafts', draftRequest);
    assert.equal(made.statusCode, 201);
    const identical = await send('/drafts', draftRequest);
    assert.equal(identical.json().draftId, made.json().draftId);
    assert.equal((await app.inject({ url: prefix + '/drafts/' + made.json().draftId, headers: publicHeaders })).json().status, 'operator-review-pending');
    assert.equal((await app.inject({ url: prefix + '/drafts/' + made.json().draftId })).statusCode, 401);
    const idempotencyKey = { 'idempotency-key': randomUUID() };
    const originalVisit = await send('/presence', body, idempotencyKey);
    assert.equal(originalVisit.statusCode, 201);
    assert.equal((await send('/presence', body, idempotencyKey)).json().eventId, originalVisit.json().eventId);
    assert.equal((await send('/presence', { island: 'bounty', escrow }, idempotencyKey)).json().code, 'idempotency-key-conflict');

    liveEscrows.set(escrow, { draft: sha('draft'), rules: sha('rules'), cutoff: chainTime + 3600 });
    liveEscrows.set(escrowB, { draft: made.json().draftId, rules: made.json().rulesHash, cutoff: draftRequest.submitUntil });
    db.prepare('UPDATE drafts SET package_digest=? WHERE draft_id=?').run(packages[deal].manifest, sha('draft'));
    db.prepare('UPDATE bounties SET submit_until=? WHERE escrow=?').run(String(chainTime + 3600), escrow);
    db.prepare('INSERT INTO checkpoints VALUES(?,?,?,?,?,?,?,?)')
      .run(11155111, 'market', 80, sha('block'), 81, 79, now(), chainTime);
    db.prepare('INSERT INTO bounties VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(11155111, escrowB, made.json().draftId, made.json().rulesHash, wallet, cfg.token, cfg.treasury,
        '1000000000', String(draftRequest.submitUntil), String(draftRequest.finalizeUntil), sha('open-b'), 2, null);
    const files = { bytes: Buffer.from('export default 1;').toString('base64') };
    hostReady = false;
    assert.equal((await send('/bounties/' + escrow + '/artifacts', files)).json().code, 'isolated-runner-unavailable');
    hostReady = true;
    const entryA = await send('/bounties/' + escrow + '/artifacts', files);
    assert.equal(entryA.statusCode, 200);
    const uploadHash = entryA.json().hash;
    assert.equal((await send('/bounties/' + escrowB + '/entry-permit', { sourceHash: uploadHash })).statusCode, 404);
    const ticketA = await send('/bounties/' + escrow + '/entry-permit', { sourceHash: uploadHash });
    assert.equal(ticketA.statusCode, 200);
    const replay = await send('/bounties/' + escrow + '/entry-permit', { sourceHash: uploadHash });
    assert.deepEqual(replay.json(), ticketA.json());
    const entryB = await send('/bounties/' + escrowB + '/artifacts', files);
    assert.equal(entryB.statusCode, 200);
    assert.equal(entryB.json().hash, uploadHash);
    const ticketB = await send('/bounties/' + escrowB + '/entry-permit', { sourceHash: uploadHash });
    assert.equal(ticketB.statusCode, 200);
    assert.equal(ticketB.json().domain.verifyingContract, escrowB);
    assert.notEqual(ticketB.json().signature, ticketA.json().signature);
    assert.equal((await send('/bounties/' + escrowB + '/artifacts', files)).statusCode, 429);
  } finally {
    await app.close();
    db.close();
  }
});
