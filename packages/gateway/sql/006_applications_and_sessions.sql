CREATE TABLE applications (
  id VARCHAR(64) PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  name TEXT NOT NULL,
  policy JSONB NOT NULL DEFAULT '{"preset":"server_managed"}',
  policy_version INT NOT NULL DEFAULT 1,
  session_ttl_seconds INT NOT NULL DEFAULT 604800 CHECK (session_ttl_seconds > 0),
  session_max_ttl_seconds INT NOT NULL DEFAULT 2592000 CHECK (session_max_ttl_seconds >= session_ttl_seconds AND session_max_ttl_seconds <= 2592000),
  push_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO applications (id, name) VALUES ('default', 'Default');
CREATE TABLE users (
  application_id VARCHAR(64) NOT NULL REFERENCES applications(id),
    id VARCHAR(128) NOT NULL,
  nickname TEXT, profile_url TEXT, metadata JSONB NOT NULL DEFAULT '{}',
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (application_id, id)
);
INSERT INTO users (application_id, id)
SELECT 'default', user_id FROM channel_participants
UNION SELECT 'default', sender_id FROM messages
UNION SELECT 'default', user_id FROM read_receipts;
-- Existing identifiers were unrestricted VARCHAR(128). Preserve them exactly;
-- enforce the new contract for new identities, while allowing profile/status
-- changes that preserve a grandfathered identity exactly. A NOT VALID CHECK
-- would still reject those updates, so validate inserts and ID changes here.
CREATE FUNCTION enforce_user_identifier() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.id ~ '^[A-Za-z0-9._~@:+-]{1,128}$' OR
    (TG_OP = 'UPDATE' AND NEW.id = OLD.id AND NEW.application_id = OLD.application_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Invalid new user identifier'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'users_identifier_check';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER users_identifier_check BEFORE INSERT OR UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION enforce_user_identifier();
ALTER TABLE channels ADD COLUMN application_id VARCHAR(64) NOT NULL DEFAULT 'default' REFERENCES applications(id);
ALTER TABLE channels ADD CONSTRAINT channels_application_key UNIQUE (id, application_id);
ALTER TABLE channel_participants ADD COLUMN application_id VARCHAR(64) NOT NULL DEFAULT 'default';
ALTER TABLE channel_participants ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE channel_participants ADD CONSTRAINT participant_application_fk FOREIGN KEY (channel_id, application_id) REFERENCES channels(id, application_id);
ALTER TABLE channel_participants ADD CONSTRAINT participant_user_fk FOREIGN KEY (application_id, user_id) REFERENCES users(application_id, id);
CREATE INDEX participant_user_application ON channel_participants(application_id, user_id) WHERE left_at IS NULL;
CREATE TABLE sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id VARCHAR(64) NOT NULL, user_id VARCHAR(128) NOT NULL,
  issued_by VARCHAR(64) NOT NULL, expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  FOREIGN KEY (application_id, user_id) REFERENCES users(application_id, id)
);
CREATE INDEX sessions_user_idx ON sessions(application_id, user_id) WHERE revoked_at IS NULL;
CREATE TABLE service_nonces (
  service VARCHAR(64) NOT NULL, nonce TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (service, nonce)
);
CREATE INDEX nonce_expiry ON service_nonces(expires_at);
CREATE TABLE audit_events (
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  service VARCHAR(64), application_id VARCHAR(64), action VARCHAR(64) NOT NULL,
  target JSONB NOT NULL, decision VARCHAR(8) NOT NULL CHECK (decision IN ('allow','deny')), request_id TEXT
);

CREATE OR REPLACE FUNCTION notify_membership_change() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('kithwire_membership', json_build_object(
    'application_id', COALESCE(NEW.application_id, OLD.application_id),
    'channel_id', COALESCE(NEW.channel_id, OLD.channel_id),
    'user_id', COALESCE(NEW.user_id, OLD.user_id),
    'action', CASE WHEN TG_OP = 'DELETE' THEN 'left'
      WHEN TG_OP = 'INSERT' OR (NEW.left_at IS NULL AND OLD.left_at IS NOT NULL) THEN 'joined'
      WHEN NEW.left_at IS NOT NULL AND OLD.left_at IS NULL THEN 'left' ELSE 'updated' END,
    'role', COALESCE(NEW.role, OLD.role))::text);
  PERFORM pg_notify('kithwire_control', json_build_object(
    'app', COALESCE(NEW.application_id, OLD.application_id),
    'channel_id', COALESCE(NEW.channel_id, OLD.channel_id))::text);
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION notify_session_change() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
    PERFORM pg_notify('kithwire_auth', json_build_object('sid', NEW.id)::text);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER session_auth_notify AFTER UPDATE ON sessions FOR EACH ROW EXECUTE FUNCTION notify_session_change();

CREATE FUNCTION notify_user_change() RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    PERFORM pg_notify('kithwire_auth', json_build_object('app', NEW.application_id, 'user_id', NEW.id)::text);
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_auth_notify AFTER UPDATE ON users FOR EACH ROW EXECUTE FUNCTION notify_user_change();

CREATE FUNCTION notify_policy_change() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('kithwire_control', json_build_object('app', NEW.id)::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER application_control_notify AFTER UPDATE ON applications FOR EACH ROW EXECUTE FUNCTION notify_policy_change();
CREATE FUNCTION notify_channel_change() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('kithwire_control', json_build_object('app', NEW.application_id, 'channel_id', NEW.id)::text);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER channel_control_notify AFTER UPDATE ON channels FOR EACH ROW EXECUTE FUNCTION notify_channel_change();
