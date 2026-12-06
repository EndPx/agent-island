CREATE TABLE onboarding_invites (
  invite_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  wallet TEXT,
  bound_at INTEGER,
  revoked_at INTEGER,
  CHECK ((wallet IS NULL) = (bound_at IS NULL))
) STRICT;

ALTER TABLE sessions ADD COLUMN onboarding_invite_hash TEXT REFERENCES onboarding_invites(invite_hash);
