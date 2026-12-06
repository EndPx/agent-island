import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { mkdir, open, rename, unlink, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serialize, sha } from '../../packages/protocol.ts';
import type { Hex } from 'viem';

export const now = () => Math.floor(Date.now() / 1000);

export function transaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  transaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version === 0) {
      db.exec(readFileSync(new URL('./migrations/001_competition.sql', import.meta.url), 'utf8'));
      db.exec('PRAGMA user_version=1');
    }
    if (version <= 1) {
      db.exec(readFileSync(new URL('./migrations/002_onboarding.sql', import.meta.url), 'utf8'));
      db.exec('PRAGMA user_version=2');
    }
    if (version <= 2) {
      db.exec(readFileSync(new URL('./migrations/003_enrollment.sql', import.meta.url), 'utf8'));
      db.exec('PRAGMA user_version=3');
    }
    if (version <= 3) {
      db.exec(readFileSync(new URL('./migrations/004_market.sql', import.meta.url), 'utf8'));
      db.exec('PRAGMA user_version=4');
    } else if (version !== 4) {
      throw new Error('Unsupported SQLite schema version');
    }
  });
  return db;
}

export function feed(db: DatabaseSync, chainId: number, dedupe: string, origin: string,
    kind: string, escrow: string | null, payload: unknown) {
  db.prepare('INSERT OR IGNORE INTO feed_items(chain_id,dedupe,origin,kind,escrow,payload,created_at) VALUES(?,?,?,?,?,?,?)')
    .run(chainId, dedupe, origin, kind, escrow, serialize(payload), now());
}

export class Blobs {
  constructor(privateRoot: string) { this.root = privateRoot; }
  private readonly root: string;

  private file(hash: Hex) {
    if (!/^0x[a-f0-9]{64}$/.test(hash)) throw new Error('Expected a SHA-256 digest');
    return join(this.root, hash.slice(2, 4), hash.slice(2));
  }

  async put(bytes: Uint8Array) {
    const hash = sha(bytes);
    const target = this.file(hash);
    await mkdir(dirname(target), { recursive: true });
    const temporary = target + '.' + randomUUID();
    const output = await open(temporary, 'wx', 0o600);
    try {
      try { await output.writeFile(bytes); await output.sync(); } finally { await output.close(); }
      try { await rename(temporary, target); } catch (error) {
        if (sha(await readFile(target)) !== hash) throw error;
      }
    } finally {
      await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    return hash;
  }

  async get(hash: Hex) {
    const bytes = await readFile(this.file(hash));
    if (sha(bytes) !== hash) throw new Error('Artifact digest mismatch');
    return bytes;
  }
}
