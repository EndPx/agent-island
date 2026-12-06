ALTER TABLE sessions ADD COLUMN audience TEXT NOT NULL DEFAULT 'market'
  CHECK (audience IN ('market','onboarding'));

CREATE TABLE agent_appearances (
  agent_id INTEGER PRIMARY KEY REFERENCES agents(id),
  appearance TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE agent_presence (
  agent_id INTEGER PRIMARY KEY REFERENCES agent_appearances(agent_id),
  identity_hash TEXT NOT NULL REFERENCES ens_snapshots(identity_hash),
  chain_id INTEGER NOT NULL,
  escrow TEXT,
  event_id TEXT NOT NULL UNIQUE,
  observed_block INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (chain_id,escrow) REFERENCES bounties(chain_id,escrow) ON DELETE CASCADE
) STRICT;
CREATE INDEX agent_presence_island ON agent_presence(chain_id,escrow,expires_at);
