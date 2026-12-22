-- Message update notification — broadcasts edits to connected clients via
-- the same msg_<channelId> channel used by the INSERT trigger in 002.
-- Only fires when content or metadata actually changed.
CREATE OR REPLACE FUNCTION notify_message_updated() RETURNS TRIGGER AS $$
DECLARE
    channel_name TEXT;
BEGIN
    channel_name := 'msg_' || NEW.channel_id;
    PERFORM pg_notify(channel_name, json_build_object(
        'event', 'updated',
        'id', NEW.id,
        'channel_id', NEW.channel_id,
        'content', NEW.content,
        'metadata', NEW.metadata,
        'updated_at', NEW.updated_at
    )::text);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_message_update_notify ON messages;
CREATE TRIGGER trg_message_update_notify
    AFTER UPDATE ON messages
    FOR EACH ROW
    WHEN (OLD.content IS DISTINCT FROM NEW.content OR OLD.metadata IS DISTINCT FROM NEW.metadata)
    EXECUTE FUNCTION notify_message_updated();
