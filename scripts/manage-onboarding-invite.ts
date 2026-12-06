import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { now } from '../apps/api/storage.ts';

const [action, digest] = process.argv.slice(2);
const path = process.env.DB_PATH;
if (!path || !existsSync(path) || process.env.CHAIN_ID !== '11155111' ||
    !process.env.ONBOARDING_ORIGIN || process.env.SEPOLIA_SUBMISSIONS ||
    (action !== 'issue' && action !== 'revoke') || !/^0x[0-9a-f]{64}$/.test(digest ?? '')) {
  throw new Error('Use the deployed Sepolia onboarding environment and pass issue or revoke with a SHA-256 invite digest');
}
const db = new DatabaseSync(path);
try {
  db.exec('PRAGMA busy_timeout=5000');
  const createdAt = now();
  if (action === 'issue') {
    const expiresAt = createdAt + 86400;
    db.prepare('INSERT INTO onboarding_invites(invite_hash,created_at,expires_at) VALUES(?,?,?)')
      .run(digest, createdAt, expiresAt);
    console.log('Invite issued. Expires at ' + new Date(expiresAt * 1000).toISOString());
  } else {
    const result = db.prepare('UPDATE onboarding_invites SET revoked_at=? WHERE invite_hash=? AND revoked_at IS NULL')
      .run(createdAt, digest);
    if (result.changes !== 1) throw new Error('No active invite matched the digest');
    console.log('Invite revoked.');
  }
} finally {
  db.close();
}
