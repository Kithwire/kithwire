-- Per-User multiplier of every per-User rate limit, set through
-- the Admin API (an Agent serving many Channels is one User). 1 keeps the
-- configured limits; per-Channel limits never scale. An integer keeps the
-- GCRA buckets exact (src/rate-limit/limiter.ts), and the bound keeps a
-- mistyped value from switching the limits off.
--
-- ADD COLUMN takes ACCESS EXCLUSIVE on users, so nothing here reads the
-- table: a constant default is recorded in the catalog only, and the range
-- check is added NOT VALID (enforced for every new or changed row from now
-- on). Migration 020 validates the existing rows in its own transaction,
-- under a lock that lets reads and writes continue.
ALTER TABLE users ADD COLUMN rate_limit_multiplier INT NOT NULL DEFAULT 1;
ALTER TABLE users ADD CONSTRAINT users_rate_limit_multiplier_check
  CHECK (rate_limit_multiplier BETWEEN 1 AND 100) NOT VALID;

-- Gateways cache the multiplier of the Users they serve
-- (src/rate-limit/user-rate-limits.ts) and drop a User's entry on this
-- notification, so a change holds within notification latency, on connected
-- sockets too. A topic of its own: a payload naming a User on kithwire_auth
-- revokes that User's sessions. A deleted User is announced too, so an id
-- created again starts from its own row. Inserts need none: only existing
-- Users are cached, and a lost notification flushes every entry.
CREATE FUNCTION notify_user_limits_change() RETURNS TRIGGER AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM pg_notify('kithwire_users', json_build_object('app', OLD.application_id, 'user_id', OLD.id)::text);
  ELSIF NEW.rate_limit_multiplier IS DISTINCT FROM OLD.rate_limit_multiplier THEN
    PERFORM pg_notify('kithwire_users', json_build_object('app', NEW.application_id, 'user_id', NEW.id)::text);
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER user_limits_notify AFTER DELETE OR UPDATE OF rate_limit_multiplier ON users
  FOR EACH ROW EXECUTE FUNCTION notify_user_limits_change();
