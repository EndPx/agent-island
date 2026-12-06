CREATE TABLE draft_briefs (
  chain_id INTEGER NOT NULL,
  draft_id TEXT NOT NULL,
  brief TEXT NOT NULL,
  PRIMARY KEY (chain_id,draft_id),
  FOREIGN KEY (chain_id,draft_id) REFERENCES drafts(chain_id,draft_id)
) STRICT;

CREATE INDEX agent_session_expiry ON sessions(audience,expires_at);

CREATE TABLE market_permits (
  chain_id INTEGER NOT NULL,
  escrow TEXT NOT NULL,
  wallet TEXT NOT NULL,
  revision TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  response TEXT NOT NULL,
  PRIMARY KEY (chain_id,escrow,wallet,revision)
) STRICT;

CREATE TABLE presence_retries (
  agent_id INTEGER NOT NULL REFERENCES agents(id),
  key TEXT NOT NULL,
  target TEXT NOT NULL,
  response TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (agent_id,key)
) STRICT;
