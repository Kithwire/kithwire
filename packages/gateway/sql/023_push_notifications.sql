-- Offline push. Each Application may hold one Firebase service account; the
-- gateway then sends new Messages to the registered devices of members who
-- have no open socket, through Firebase Cloud Messaging (docs/push-notifications.md).

-- An Application's Firebase credentials. The private key must be recoverable
-- to sign access-token requests, so it is stored sealed (AES-256-GCM) under a
-- key derived from the session signing key `credential_kid`
-- (src/auth/sealed-secrets.ts). No API answers it.
CREATE TABLE push_configs (
  application_id VARCHAR(64) PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  client_email TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- Message text and names reach Google and lock screens only when this is
  -- set, which needs Content-read authority (messages.read).
  include_content BOOLEAN NOT NULL DEFAULT false,
  credential_kid TEXT NOT NULL,
  credential_sealed TEXT NOT NULL,
  -- Counts credential replacements: an access token is cached under it.
  generation INT NOT NULL DEFAULT 1,
  -- `operator:<id>` or `api_key:<id>`.
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- What Operators see of delivery: when Firebase last accepted a push, and
  -- the class of the last failure that was not one device's, cleared by the
  -- next success. Written at most once a minute each.
  last_sent_at TIMESTAMPTZ,
  last_error TEXT,
  last_error_at TIMESTAMPTZ
);

-- Where a User is reached: one row per installed app, by the registration
-- token Firebase gave it. A token belongs to the User who registered it last.
-- The Session that registered it stands for the sign-in: once it is revoked,
-- the device gets nothing. Its expiry does not matter, since a phone that was
-- closed for a week should still be told of a new Message.
CREATE TABLE push_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(128) NOT NULL,
  session_id UUID NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  token TEXT NOT NULL CHECK (octet_length(token) BETWEEN 1 AND 2048),
  platform TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (application_id, user_id) REFERENCES users(application_id, id) ON DELETE CASCADE,
  UNIQUE (application_id, token)
);
CREATE INDEX push_devices_user ON push_devices (application_id, user_id, registered_at DESC);
CREATE INDEX push_devices_session ON push_devices (session_id);

-- A new Message of an Application with push on, waiting to become deliveries.
-- The outbox dispatcher's claim statement writes it
-- (src/fanout/message-outbox.ts); the push worker replaces it with one row per
-- device (PushDeliveryRepository.expand). It names the Message and copies
-- nothing of it: the text is read when a push is sent, so an edit or a
-- deletion before that holds. No foreign keys: the dispatcher inserts here
-- under its 1 s lock_timeout.
CREATE TABLE push_events (
  seq BIGSERIAL PRIMARY KEY,
  application_id VARCHAR(64) NOT NULL,
  channel_id UUID NOT NULL,
  message_id BIGINT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
) WITH (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 1000
);

-- One push still owed to one device. A row leaves when Firebase accepts the
-- push, when no attempt is left, or by age: there is no history. While it is
-- here, `next_attempt_at` is when it is due (or the end of a claim's lease)
-- and `claim_token` names the one claim that may settle it.
CREATE TABLE push_deliveries (
  id BIGSERIAL PRIMARY KEY,
  application_id VARCHAR(64) NOT NULL,
  device_id UUID NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
  channel_id UUID NOT NULL,
  message_id BIGINT NOT NULL,
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL,
  claim_token UUID,
  queued_at TIMESTAMPTZ NOT NULL
) WITH (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 1000
);
CREATE INDEX push_deliveries_due ON push_deliveries (next_attempt_at, id);
CREATE INDEX push_deliveries_device ON push_deliveries (device_id);
CREATE INDEX push_deliveries_queued ON push_deliveries (queued_at);

-- Whether a Message asks to be pushed: a sender turns it off with
-- `metadata.push` false, for example on a greeting that opens a Channel.
CREATE FUNCTION wants_push(metadata jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(metadata->'push' <> 'false'::jsonb, true)
$$;

-- `metadata.visible_to`, the clients' display hint: a User it leaves out is
-- not shown the Message, so is not alerted to it. Anything but an array is
-- ignored, as clients do.
CREATE FUNCTION shown_to(metadata jsonb, member text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(metadata->'visible_to') = 'array'
    THEN metadata->'visible_to' @> to_jsonb(member) ELSE true END
$$;
