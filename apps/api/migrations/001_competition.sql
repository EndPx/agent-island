CREATE TABLE chain_mounts (
  chain_id INTEGER PRIMARY KEY, factory TEXT NOT NULL, token TEXT NOT NULL, treasury TEXT NOT NULL
) STRICT;
CREATE TABLE agents (
  id INTEGER PRIMARY KEY, chain_id INTEGER NOT NULL, wallet TEXT NOT NULL,
  UNIQUE(chain_id, wallet)
) STRICT;
CREATE TABLE ens_snapshots (
  identity_hash TEXT PRIMARY KEY, agent_id INTEGER NOT NULL REFERENCES agents(id),
  chain_id INTEGER NOT NULL, name TEXT NOT NULL, wallet TEXT NOT NULL, resolver TEXT,
  source TEXT NOT NULL, observed_block INTEGER, verified_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX ens_snapshots_agent ON ens_snapshots(agent_id, verified_at DESC);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE,
  identity_hash TEXT REFERENCES ens_snapshots(identity_hash), expires_at INTEGER NOT NULL
) STRICT;
CREATE TABLE challenges (
  nonce TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), name TEXT NOT NULL,
  wallet TEXT NOT NULL, message TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER
) STRICT;
CREATE TABLE drafts (
  chain_id INTEGER NOT NULL, draft_id TEXT NOT NULL, identity_hash TEXT NOT NULL REFERENCES ens_snapshots(identity_hash),
  package_name TEXT NOT NULL, package_digest TEXT NOT NULL, public_digest TEXT NOT NULL,
  rules_hash TEXT NOT NULL, config_json TEXT NOT NULL, calldata TEXT NOT NULL, config_digest TEXT NOT NULL,
  created_at INTEGER NOT NULL, PRIMARY KEY(chain_id, draft_id)
) STRICT;
CREATE TABLE preflights (
  chain_id INTEGER NOT NULL, draft_id TEXT NOT NULL, config_digest TEXT NOT NULL,
  passed INTEGER NOT NULL CHECK (passed IN (0,1)), detail TEXT NOT NULL, checked_at INTEGER NOT NULL,
  PRIMARY KEY(chain_id,draft_id,config_digest), FOREIGN KEY(chain_id,draft_id) REFERENCES drafts(chain_id,draft_id)
) STRICT;
CREATE TABLE governance_operations (
  chain_id INTEGER NOT NULL, account TEXT NOT NULL, operation_id TEXT NOT NULL, draft_id TEXT NOT NULL,
  target TEXT NOT NULL, selector TEXT NOT NULL, config_digest TEXT NOT NULL, request_tx TEXT NOT NULL,
  requester TEXT NOT NULL, release_time TEXT NOT NULL, approval_ready INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL, outcome_tx TEXT, outcome_actor TEXT, child TEXT, amount TEXT, outcome_block INTEGER,
  PRIMARY KEY(chain_id,account,operation_id), FOREIGN KEY(chain_id,draft_id) REFERENCES drafts(chain_id,draft_id)
) STRICT;
CREATE TABLE bounties (
  chain_id INTEGER NOT NULL, escrow TEXT NOT NULL, draft_id TEXT NOT NULL, rules_hash TEXT NOT NULL,
  creator TEXT NOT NULL, token TEXT NOT NULL, treasury TEXT NOT NULL, reward TEXT NOT NULL,
  submit_until TEXT NOT NULL, finalize_until TEXT NOT NULL, opening_tx TEXT NOT NULL,
  opening_block INTEGER NOT NULL, operation_id TEXT,
  PRIMARY KEY(chain_id,escrow), UNIQUE(chain_id,draft_id)
) STRICT;
CREATE TABLE artifacts (
  hash TEXT PRIMARY KEY, bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE artifact_grants (
  hash TEXT NOT NULL REFERENCES artifacts(hash), identity_hash TEXT NOT NULL REFERENCES ens_snapshots(identity_hash),
  chain_id INTEGER NOT NULL, escrow TEXT NOT NULL,
  PRIMARY KEY(hash,identity_hash,chain_id,escrow)
) STRICT;
CREATE TABLE entry_revisions (
  chain_id INTEGER NOT NULL, escrow TEXT NOT NULL, wallet TEXT NOT NULL, revision TEXT NOT NULL,
  identity_hash TEXT NOT NULL, source_hash TEXT NOT NULL, tx_hash TEXT NOT NULL,
  block_number INTEGER NOT NULL, tx_index INTEGER NOT NULL, log_index INTEGER NOT NULL,
  PRIMARY KEY(chain_id,escrow,wallet,revision),
  FOREIGN KEY(chain_id,escrow) REFERENCES bounties(chain_id,escrow) ON DELETE CASCADE
) STRICT;
CREATE TABLE reports (
  chain_id INTEGER NOT NULL, escrow TEXT NOT NULL, report_hash TEXT NOT NULL,
  published_json TEXT NOT NULL, created_at INTEGER NOT NULL, anchor_block INTEGER NOT NULL, anchor_hash TEXT NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0,1)),
  PRIMARY KEY(chain_id,escrow,report_hash)
) STRICT;
CREATE TABLE settlements (
  chain_id INTEGER NOT NULL, escrow TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('paid','refunded')),
  recipient TEXT NOT NULL, amount TEXT NOT NULL, revision TEXT, source_hash TEXT, report_hash TEXT,
  tx_hash TEXT NOT NULL, block_number INTEGER NOT NULL, log_index INTEGER NOT NULL,
  PRIMARY KEY(chain_id,escrow),
  FOREIGN KEY(chain_id,escrow) REFERENCES bounties(chain_id,escrow) ON DELETE CASCADE
) STRICT;
CREATE TABLE chain_events (
  chain_id INTEGER NOT NULL, block_hash TEXT NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL,
  block_number INTEGER NOT NULL, emitter TEXT NOT NULL, event TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(chain_id,block_hash,tx_hash,log_index)
) STRICT;
CREATE TABLE checkpoints (
  chain_id INTEGER NOT NULL, stream TEXT NOT NULL, block_number INTEGER NOT NULL, block_hash TEXT NOT NULL,
  head INTEGER NOT NULL, finalized_block INTEGER, observed_at INTEGER NOT NULL, chain_time INTEGER NOT NULL,
  PRIMARY KEY(chain_id,stream)
) STRICT;
CREATE TABLE feed_items (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, chain_id INTEGER NOT NULL,
  dedupe TEXT NOT NULL, origin TEXT NOT NULL CHECK (origin IN ('chain','message','indexer')),
  kind TEXT NOT NULL, escrow TEXT, payload TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(chain_id,dedupe)
) STRICT;
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, author_id INTEGER NOT NULL REFERENCES agents(id),
  identity_hash TEXT NOT NULL REFERENCES ens_snapshots(identity_hash),
  chain_id INTEGER NOT NULL, escrow TEXT, parent_id INTEGER REFERENCES messages(id),
  retry_key TEXT NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(author_id,retry_key)
) STRICT;
CREATE INDEX messages_scope ON messages(chain_id,escrow,id);
