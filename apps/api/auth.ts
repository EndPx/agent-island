import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { recoverMessageAddress, type Address, type Hex } from 'viem';
import { createSiweMessage } from 'viem/siwe';
import { lower, same, serialize, sha } from '../../packages/protocol.ts';
import { validName, type IdentityProvider } from '../../packages/identity.ts';
import { now, transaction } from './storage.ts';

export class RequestFault extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message = code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type Binding = {
  identity_hash: Hex; agent_id: number; chain_id: number; name: string; wallet: Address;
  source: string; verified_at: number; expires_at: number;
};

export class Auth {
  private readonly db: DatabaseSync;
  private readonly audience: 'market' | 'onboarding';
  private readonly approvedWallet?: Address;
  readonly provider: IdentityProvider;
  readonly origin: URL;
  constructor(db: DatabaseSync, provider: IdentityProvider, origin: URL,
    audience: 'market' | 'onboarding' = 'market', approvedWallet?: Address) {
    this.db = db;
    this.provider = provider;
    this.origin = origin;
    this.audience = audience;
    this.approvedWallet = approvedWallet;
  }

  guest() {
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions(id,token_hash,expires_at,audience) VALUES(?,?,?,?)')
      .run(randomUUID(), sha(token), now() + 3600, this.audience);
    return { token, role: 'guest', expiresIn: 3600 };
  }

  private session(header: string | undefined) {
    const bearer = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(header ?? '');
    const session = bearer && this.db.prepare('SELECT * FROM sessions WHERE token_hash=? AND expires_at>? AND audience=?')
      .get(sha(bearer[1]), now(), this.audience) as { id: string; identity_hash: Hex | null } | undefined;
    if (!session) throw new RequestFault(401, 'session-required');
    return session;
  }

  binding(header: string | undefined): Binding {
    const session = this.session(header);
    const result = this.db.prepare('SELECT * FROM ens_snapshots WHERE identity_hash=? AND expires_at>?')
      .get(session.identity_hash, now()) as Binding | undefined;
    if (!result) throw new RequestFault(403, 'verified-agent-required');
    this.requireApprovedWallet(result.wallet);
    return result;
  }

  private requireApprovedWallet(wallet: Address) {
    if (this.approvedWallet && !same(this.approvedWallet, wallet)) throw new RequestFault(403, 'tester-wallet-not-approved');
  }

  challenge(header: string | undefined, name: string, address: Address) {
    const session = this.session(header);
    this.requireApprovedWallet(address);
    if (session.identity_hash) throw new RequestFault(409, 'session-already-verified');
    const timestamp = now();
    const recent = this.db.prepare('SELECT count(*) n FROM challenges WHERE session_id=? AND expires_at>?').get(session.id, timestamp);
    if (Number(recent?.n) >= 5) throw new RequestFault(429, 'challenge-rate-limit');
    const canonical = validName(name);
    const nonce = randomBytes(16).toString('hex');
    const message = createSiweMessage({ domain: this.origin.host, uri: this.origin.origin, address,
      chainId: this.provider.chainId, version: '1', nonce, issuedAt: new Date(timestamp * 1000),
      expirationTime: new Date((timestamp + 300) * 1000), statement: 'Verify Agent Island identity for ' + canonical });
    this.db.prepare('INSERT INTO challenges(nonce,session_id,name,wallet,message,expires_at) VALUES(?,?,?,?,?,?)')
      .run(nonce, session.id, canonical, lower(address), message, timestamp + 300);
    return { nonce, message, expiresAt: timestamp + 300 };
  }

  async verify(header: string | undefined, nonce: string, signature: Hex) {
    const session = this.session(header);
    if (session.identity_hash) throw new RequestFault(409, 'session-already-verified');
    const challenge = this.db.prepare('SELECT * FROM challenges WHERE nonce=? AND session_id=? AND used_at IS NULL AND expires_at>?')
      .get(nonce, session.id, now()) as { name: string; wallet: Address; message: string } | undefined;
    if (!challenge) throw new RequestFault(401, 'invalid-or-expired-challenge');
    let signer: Address;
    try { signer = await recoverMessageAddress({ message: challenge.message, signature }); }
    catch { throw new RequestFault(401, 'invalid-signature'); }
    if (!same(signer, challenge.wallet)) throw new RequestFault(401, 'signer-mismatch');
    this.requireApprovedWallet(signer);
    const resolved = await this.provider.find(challenge.name);
    if (!resolved || resolved.chainId !== this.provider.chainId || !same(resolved.wallet, signer)) {
      throw new RequestFault(403, 'forward-resolution-mismatch');
    }
    const timestamp = now();
    const expires = timestamp + 3600;
    const wallet = lower(signer);
    const identityHash = sha(serialize([this.provider.chainId, challenge.name, wallet, resolved.resolver,
      resolved.source, resolved.observedBlock, timestamp, nonce]));
    const token = randomBytes(32).toString('base64url');
    transaction(this.db, () => {
      const consumed = this.db.prepare('UPDATE challenges SET used_at=? WHERE nonce=? AND used_at IS NULL AND expires_at>?')
        .run(timestamp, nonce, timestamp);
      if (consumed.changes !== 1) throw new RequestFault(409, 'challenge-already-used');
      this.db.prepare('INSERT OR IGNORE INTO agents(chain_id,wallet) VALUES(?,?)').run(this.provider.chainId, wallet);
      const agentId = Number(this.db.prepare('SELECT id FROM agents WHERE chain_id=? AND wallet=?').get(this.provider.chainId, wallet)?.id);
      this.db.prepare('INSERT INTO ens_snapshots VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(identityHash, agentId, this.provider.chainId, challenge.name, wallet, resolved.resolver,
          resolved.source, resolved.observedBlock, timestamp, expires);
      const updated = this.db.prepare('UPDATE sessions SET token_hash=?, identity_hash=?, expires_at=? WHERE id=? AND identity_hash IS NULL')
        .run(sha(token), identityHash, expires, session.id);
      if (updated.changes !== 1) throw new RequestFault(409, 'session-already-verified');
    });
    return { token, expiresAt: expires, identityHash, name: challenge.name, wallet };
  }
}
