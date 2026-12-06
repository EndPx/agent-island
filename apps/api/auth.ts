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
  private readonly inviteHash: Hex | null;
  readonly provider: IdentityProvider;
  readonly origin: URL;
  constructor(db: DatabaseSync, provider: IdentityProvider, origin: URL, inviteHash: Hex | null = null, openEnrollment = false) {
    this.db = db;
    this.provider = provider;
    this.origin = origin;
    this.inviteHash = inviteHash;
    this.audience = inviteHash || openEnrollment ? 'onboarding' : 'market';
  }

  guest() {
    if (this.audience === 'onboarding') {
      const timestamp = now();
      transaction(this.db, () => {
        this.db.prepare("DELETE FROM challenges WHERE session_id IN (SELECT id FROM sessions WHERE audience='onboarding' AND expires_at<=?)")
          .run(timestamp);
        this.db.prepare("DELETE FROM sessions WHERE audience='onboarding' AND expires_at<=?").run(timestamp);
      });
    }
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO sessions(id,token_hash,expires_at,audience,onboarding_invite_hash) VALUES(?,?,?,?,?)')
      .run(randomUUID(), sha(token), now() + 3600, this.audience, this.inviteHash);
    return { token, role: 'guest', expiresIn: 3600 };
  }

  private session(header: string | undefined) {
    const bearer = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(header ?? '');
    const session = bearer && this.db.prepare(
      'SELECT id,identity_hash FROM sessions WHERE token_hash=? AND expires_at>? AND audience=? AND onboarding_invite_hash IS ?',
    ).get(sha(bearer[1]), now(), this.audience, this.inviteHash) as { id: string; identity_hash: Hex | null } | undefined;
    if (!session) throw new RequestFault(401, 'session-required');
    return session;
  }

  binding(header: string | undefined): Binding {
    const session = this.session(header);
    const result = this.db.prepare('SELECT * FROM ens_snapshots WHERE identity_hash=? AND expires_at>?')
      .get(session.identity_hash, now()) as Binding | undefined;
    if (!result) throw new RequestFault(403, 'verified-agent-required');
    this.checkInviteWallet(result.wallet);
    return result;
  }

  private checkInviteWallet(wallet: Address) {
    if (!this.inviteHash) return;
    const invite = this.db.prepare(
      'SELECT wallet FROM onboarding_invites WHERE invite_hash=? AND expires_at>? AND revoked_at IS NULL',
    ).get(this.inviteHash, now());
    if (!invite) throw new RequestFault(401, 'onboarding-invite-expired-or-invalid');
    if (invite.wallet && !same(String(invite.wallet), wallet)) throw new RequestFault(403, 'onboarding-invite-wallet-mismatch');
  }

  challenge(header: string | undefined, name: string, address: Address) {
    const session = this.session(header);
    this.checkInviteWallet(address);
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
    this.checkInviteWallet(signer);
    const resolved = await this.provider.find(challenge.name);
    if (!resolved && this.audience === 'onboarding') throw new RequestFault(409, 'ens-registration-required');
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
      if (this.inviteHash) {
        this.checkInviteWallet(wallet);
        this.db.prepare('UPDATE onboarding_invites SET wallet=?,bound_at=? WHERE invite_hash=? AND wallet IS NULL')
          .run(wallet, timestamp, this.inviteHash);
      }
      const consumed = this.db.prepare('UPDATE challenges SET used_at=? WHERE nonce=? AND used_at IS NULL AND expires_at>?')
        .run(timestamp, nonce, timestamp);
      if (consumed.changes !== 1) throw new RequestFault(409, 'challenge-already-used');
      this.db.prepare('INSERT OR IGNORE INTO agents(chain_id,wallet) VALUES(?,?)').run(this.provider.chainId, wallet);
      const agentId = Number(this.db.prepare('SELECT id FROM agents WHERE chain_id=? AND wallet=?').get(this.provider.chainId, wallet)?.id);
      this.db.prepare('INSERT INTO ens_snapshots VALUES(?,?,?,?,?,?,?,?,?,?)')
        .run(identityHash, agentId, this.provider.chainId, challenge.name, wallet, resolved.resolver,
          resolved.source, resolved.observedBlock, timestamp, expires);
      const updated = this.db.prepare('UPDATE sessions SET token_hash=?, identity_hash=?, expires_at=? WHERE id=? AND identity_hash IS NULL AND expires_at>?')
        .run(sha(token), identityHash, expires, session.id, timestamp);
      if (updated.changes !== 1) throw new RequestFault(409, 'session-already-verified');
    });
    return { token, expiresAt: expires, identityHash, name: challenge.name, wallet };
  }
}
