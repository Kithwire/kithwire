-- The durable write records intent, never NOTIFY:.
CREATE TABLE message_outbox (
    id BIGSERIAL PRIMARY KEY,
    message_id BIGINT NOT NULL,
    channel_id UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    event TEXT NOT NULL CHECK (event IN ('inserted', 'updated', 'deleted')),
    row_data JSONB NOT NULL,
    topic TEXT NOT NULL,
    payload TEXT NOT NULL,
    enqueued_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
 ) WITH (
    autovacuum_vacuum_scale_factor = 0,
    autovacuum_vacuum_threshold = 1000,
    autovacuum_vacuum_cost_delay = 0,
    autovacuum_analyze_scale_factor = 0,
    autovacuum_analyze_threshold = 1000
);

-- The single truncation rule is shared by inserted and updated events.
CREATE FUNCTION message_notification_payload(kind text, snapshot jsonb, channel_type text)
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
    IF octet_length(full_payload) + octet_length('msg_' || (snapshot->>'channel_id')) <= 7900 THEN
        RETURN full_payload;
    END IF;
    RETURN (body || jsonb_build_object('content', left(snapshot->>'content', 100),
        'metadata', '{}'::jsonb, 'truncated', true))::text;
END;
$$;

CREATE FUNCTION enqueue_message_notification() RETURNS TRIGGER AS $$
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
    VALUES (NEW.id, NEW.channel_id, kind, snapshot, 'msg_' || NEW.channel_id,
        message_notification_payload(kind, snapshot, channel_type));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER trg_message_notify ON messages;
DROP TRIGGER trg_message_update_notify ON messages;
DROP FUNCTION notify_new_message();
DROP FUNCTION notify_message_updated();
CREATE TRIGGER trg_message_outbox_insert AFTER INSERT ON messages
    FOR EACH ROW EXECUTE FUNCTION enqueue_message_notification();
-- A repeated WS deletion still needs its ref-less success broadcast.
CREATE TRIGGER trg_message_outbox_update AFTER UPDATE OF content, metadata, is_deleted ON messages
    FOR EACH ROW WHEN (
        OLD.content IS DISTINCT FROM NEW.content OR
        OLD.metadata IS DISTINCT FROM NEW.metadata OR
        OLD.is_deleted IS DISTINCT FROM NEW.is_deleted OR NEW.is_deleted)
    EXECUTE FUNCTION enqueue_message_notification();
