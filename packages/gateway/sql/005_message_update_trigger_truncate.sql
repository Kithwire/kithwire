-- Card Actions append to metadata._actions, so an edited row can exceed the
-- 8000-byte PG NOTIFY payload cap. Mirror the INSERT trigger's guard (002):
-- oversized payloads carry only fixed-size fields plus `truncated: true`, and
-- the notifier re-reads the row before broadcasting message.updated.
CREATE OR REPLACE FUNCTION notify_message_updated() RETURNS TRIGGER AS $$
DECLARE
    payload TEXT;
    full_payload TEXT;
    channel_name TEXT;
BEGIN
    channel_name := 'msg_' || NEW.channel_id;

    full_payload := json_build_object(
        'event', 'updated',
        'id', NEW.id,
        'channel_id', NEW.channel_id,
        'content', NEW.content,
        'metadata', NEW.metadata,
        'updated_at', NEW.updated_at
    )::text;

    IF octet_length(full_payload) + octet_length(channel_name) <= 7900 THEN
        payload := full_payload;
    ELSE
        payload := json_build_object(
            'event', 'updated',
            'id', NEW.id,
            'channel_id', NEW.channel_id,
            'content', left(NEW.content, 100),
            'metadata', '{}'::jsonb,
            'updated_at', NEW.updated_at,
            'truncated', true
        )::text;
    END IF;

    PERFORM pg_notify(channel_name, payload);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
