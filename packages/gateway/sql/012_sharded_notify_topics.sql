-- Migrations finish before gateways start; no live cutover lock.

CREATE FUNCTION message_notify_topic(channel_id uuid) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT 'msg_s' || left(channel_id::text, 2)
$$;

CREATE OR REPLACE FUNCTION message_notification_payload(kind text, snapshot jsonb, channel_type text)
RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    body jsonb;
    full_payload text;
BEGIN
    IF kind = 'deleted' THEN
        body := jsonb_build_object('event', kind, 'id', snapshot->'id',
            'channel_id', snapshot->'channel_id');
    ELSIF kind = 'updated' THEN
        body := jsonb_build_object('event', kind, 'id', snapshot->'id',
            'channel_id', snapshot->'channel_id', 'content', snapshot->'content',
            'metadata', snapshot->'metadata', 'updated_at', snapshot->'updated_at');
    ELSE
        body := snapshot - ARRAY['is_deleted', 'updated_at'] ||
            jsonb_build_object('channel_type', channel_type);
    END IF;
    full_payload := body::text;
    IF octet_length(full_payload) + octet_length(message_notify_topic((snapshot->>'channel_id')::uuid)) <= 7900 THEN
        RETURN full_payload;
    END IF;
    RETURN (body || jsonb_build_object('content', left(snapshot->>'content', 100),
        'metadata', '{}'::jsonb, 'truncated', true))::text;
END;
$$;

CREATE OR REPLACE FUNCTION enqueue_message_notification() RETURNS TRIGGER AS $$
DECLARE
    kind text;
    snapshot jsonb;
    channel_type text;
BEGIN
    kind := CASE WHEN TG_OP = 'INSERT' THEN 'inserted'
        WHEN NEW.is_deleted THEN 'deleted' ELSE 'updated' END;
    snapshot := to_jsonb(NEW) - 'search_vector';
    IF kind = 'inserted' THEN
        SELECT c.type INTO channel_type FROM channels c WHERE c.id = NEW.channel_id;
    END IF;
    INSERT INTO message_outbox (message_id, channel_id, event, row_data, topic, payload)
    VALUES (NEW.id, NEW.channel_id, kind, snapshot, message_notify_topic(NEW.channel_id),
        message_notification_payload(kind, snapshot, channel_type));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

UPDATE message_outbox SET topic = message_notify_topic(channel_id);

-- Time and xid are independently selective (including old transactions that
-- commit late). PostgreSQL can BitmapOr these indexes before shard filtering.
CREATE INDEX channel_dispatch_watermarks_time_idx ON channel_dispatch_watermarks(dispatched_at);
CREATE INDEX channel_dispatch_watermarks_xid_idx ON channel_dispatch_watermarks(dispatch_xid);

-- Join catch-up reads only the concurrent window, never the channel's history.
CREATE INDEX idx_messages_channel_created_at ON messages (channel_id, created_at, id)
    WHERE is_deleted = false;

-- Preserve the exact database join timestamp in the lane-0 notification.
CREATE OR REPLACE FUNCTION notify_membership_change() RETURNS TRIGGER AS $$
BEGIN
  PERFORM pg_notify('kithwire_membership', json_build_object(
    'application_id', COALESCE(NEW.application_id, OLD.application_id),
    'channel_id', COALESCE(NEW.channel_id, OLD.channel_id),
    'user_id', COALESCE(NEW.user_id, OLD.user_id),
    'joined_at', COALESCE(NEW.joined_at, OLD.joined_at),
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
