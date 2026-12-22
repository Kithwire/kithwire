-- Backends authenticate with Application-owned API keys; legacy V4
-- service signing and its replay table are removed.

-- Only the SHA-256 of the whole key is stored, and its first 15 characters
-- for display. Grants are checked against the action catalog in code
-- (src/auth/admin-actions.ts). Rolling replaces secret_hash and prefix in
-- place; revoking sets revoked_at, so the row and its audit history remain.
CREATE TABLE api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id VARCHAR(64) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  prefix VARCHAR(15) NOT NULL,
  secret_hash BYTEA NOT NULL UNIQUE CHECK (octet_length(secret_hash) = 32),
  grants TEXT[] NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Who created the key, `operator:<id>` or `api_key:<id>`; NULL for the CLI.
  created_by TEXT,
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
-- A name identifies one usable key of an Application; revoked keys keep theirs.
CREATE UNIQUE INDEX api_keys_active_name ON api_keys (application_id, name)
  WHERE revoked_at IS NULL;
-- The Admin API lists an Application's keys newest first.
CREATE INDEX api_keys_application_created ON api_keys (application_id, created_at DESC, id DESC);

DROP TABLE service_nonces;

-- Who acted: an Operator, an API key, or (rows written before this
-- migration) a V4 service name.
ALTER TABLE audit_events ADD COLUMN actor_type VARCHAR(16), ADD COLUMN actor_id TEXT;
UPDATE audit_events SET actor_type = 'legacy_service', actor_id = service;
ALTER TABLE audit_events ALTER COLUMN actor_type SET NOT NULL;
ALTER TABLE audit_events ADD CONSTRAINT audit_events_actor_type_check
  CHECK (actor_type IN ('operator', 'api_key', 'legacy_service'));
ALTER TABLE audit_events DROP COLUMN service;
CREATE INDEX audit_events_application_at ON audit_events (application_id, at DESC);
