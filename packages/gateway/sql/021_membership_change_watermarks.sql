-- Evidence of membership changes a lost `kithwire_membership` LISTEN
-- missed. Like migration 011's dispatch watermarks, each mark is the database
-- statement time and the writing transaction's xid8: a gateway recovering a
-- lane reads every participant changed since its last checkpoint minus two
-- seconds, or by a transaction that may have been in flight at it.
--
-- The participant row is its own mark: the gateway never deletes one (leaving
-- sets left_at), so one row per (channel, user) holds the latest change. A
-- direct-SQL DELETE or TRUNCATE leaves no row to read; it advances one
-- deployment-wide deletion mark instead, which turns recovery back into a
-- reconnect of every socket.
--
-- Upgrade: the migration runs in one transaction, so it holds ACCESS
-- EXCLUSIVE on channel_participants from the column additions through both
-- index builds. Joins, departures and channel reads wait for it: on a large
-- table, run it in a maintenance window (docs/operations.md).
--
-- Each activation of a membership (an insert, or a departed member made
-- active again) takes a new number from one sequence. Every other update,
-- a departure included, keeps both the activation and joined_at, so the
-- gateway tells a rejoin from the membership a socket was registered by
-- through the number, never through a clock, and joined_at changes only when
-- a membership starts: it is the rejoin's catch-up cursor. The sequence
-- belongs to no column, so TRUNCATE ... RESTART IDENTITY cannot restart it
-- below numbers connected sockets still hold. A row's (channel, user) key
-- never changes: an update that would move it is refused, since the
-- notification and the mark would name only the new key.
--
-- change_xid holds the full 64-bit xid8 as BIGINT: participant rows are read
-- with SELECT *, and the gateway's driver has no xid8 codec.
CREATE SEQUENCE channel_participants_activation_seq;

ALTER TABLE channel_participants
    ADD COLUMN changed_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    ADD COLUMN change_xid BIGINT NOT NULL DEFAULT pg_current_xact_id()::text::bigint,
    ADD COLUMN activation BIGINT NOT NULL DEFAULT nextval('channel_participants_activation_seq');

CREATE FUNCTION stamp_membership_change() RETURNS TRIGGER AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND (NEW.channel_id IS DISTINCT FROM OLD.channel_id
        OR NEW.user_id IS DISTINCT FROM OLD.user_id
        OR NEW.application_id IS DISTINCT FROM OLD.application_id) THEN
        RAISE EXCEPTION 'A participant''s channel, user and application cannot change'
            USING ERRCODE = 'check_violation';
    END IF;
    NEW.changed_at := statement_timestamp();
    NEW.change_xid := pg_current_xact_id()::text::bigint;
    IF TG_OP = 'INSERT' THEN
        NEW.activation := nextval('channel_participants_activation_seq');
    ELSIF OLD.left_at IS NOT NULL AND NEW.left_at IS NULL THEN
        NEW.activation := nextval('channel_participants_activation_seq');
    ELSE
        NEW.activation := OLD.activation;
        NEW.joined_at := OLD.joined_at;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Every insert and update notifies (trg_membership_notify), so every one marks.
CREATE TRIGGER trg_membership_change_mark
    BEFORE INSERT OR UPDATE ON channel_participants
    FOR EACH ROW EXECUTE FUNCTION stamp_membership_change();

-- Time and xid are independently selective; recovery BitmapOrs them.
CREATE INDEX channel_participants_changed_at_idx ON channel_participants (changed_at);
CREATE INDEX channel_participants_change_xid_idx ON channel_participants (change_xid);

CREATE TABLE membership_deletion_watermark (
    singleton BOOLEAN PRIMARY KEY DEFAULT true CHECK (singleton),
    deleted_at TIMESTAMPTZ NOT NULL,
    delete_xid xid8 NOT NULL
);

-- The row lock orders concurrent deletions, so a later mark cannot hide an
-- earlier one that was still in flight at a checkpoint.
CREATE FUNCTION mark_membership_deletion() RETURNS void AS $$
    INSERT INTO membership_deletion_watermark (deleted_at, delete_xid)
    VALUES (statement_timestamp(), pg_current_xact_id())
    ON CONFLICT (singleton) DO UPDATE SET
        deleted_at = EXCLUDED.deleted_at, delete_xid = EXCLUDED.delete_xid;
$$ LANGUAGE sql;

CREATE FUNCTION record_membership_deletion() RETURNS TRIGGER AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM deleted_participants) THEN
        PERFORM mark_membership_deletion();
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_membership_deletion_mark AFTER DELETE ON channel_participants
    REFERENCING OLD TABLE AS deleted_participants
    FOR EACH STATEMENT EXECUTE FUNCTION record_membership_deletion();

-- A TRUNCATE trigger has no transition table: it always marks.
CREATE FUNCTION record_membership_truncation() RETURNS TRIGGER AS $$
BEGIN
    PERFORM mark_membership_deletion();
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_membership_truncation_mark AFTER TRUNCATE ON channel_participants
    FOR EACH STATEMENT EXECUTE FUNCTION record_membership_truncation();

-- The notification of migration 017, carrying the activation it reports.
CREATE OR REPLACE FUNCTION notify_membership_change() RETURNS TRIGGER AS $$
DECLARE
  app text := COALESCE(NEW.application_id, OLD.application_id);
  channel uuid := COALESCE(NEW.channel_id, OLD.channel_id);
  member text := COALESCE(NEW.user_id, OLD.user_id);
  change text := CASE WHEN TG_OP = 'DELETE' THEN 'left'
    WHEN TG_OP = 'INSERT' OR (NEW.left_at IS NULL AND OLD.left_at IS NOT NULL) THEN 'joined'
    WHEN NEW.left_at IS NOT NULL AND OLD.left_at IS NULL THEN 'left' ELSE 'updated' END;
  interest record;
BEGIN
  PERFORM pg_notify('kithwire_membership', json_build_object(
    'application_id', app,
    'channel_id', channel,
    'user_id', member,
    'joined_at', COALESCE(NEW.joined_at, OLD.joined_at),
    'activation', COALESCE(NEW.activation, OLD.activation),
    'action', change,
    'role', COALESCE(NEW.role, OLD.role))::text);
  PERFORM pg_notify('kithwire_control', json_build_object(
    'app', app, 'channel_id', channel)::text);
  IF change NOT IN ('joined', 'left') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  SELECT * INTO interest FROM webhook_interest(app, 'participant.' || change);
  IF cardinality(interest.endpoints) = 0 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  PERFORM enqueue_webhook_event(app, 'participant.' || change, channel,
    CASE WHEN change = 'joined'
      THEN jsonb_build_object('user_id', member, 'role', NEW.role, 'joined_at', NEW.joined_at)
      ELSE jsonb_build_object('user_id', member) END,
    NULL, interest.endpoints, '{}');
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
