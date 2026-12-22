-- Real-time message notification (full payload for zero-query fan-out)
-- PG NOTIFY limit is 8000 bytes for the payload string.
-- The channel name 'msg_<uuid>' adds ~40 bytes overhead.
-- Payload plus channel name up to 7900 bytes is sent in full; the truncated
-- fallback uses fixed-size fields only (~500 bytes), which is always safe.
CREATE OR REPLACE FUNCTION notify_new_message() RETURNS TRIGGER AS $$
DECLARE
    payload TEXT;
    full_payload TEXT;
    channel_name TEXT;
BEGIN
    channel_name := 'msg_' || NEW.channel_id;

    full_payload := json_build_object(
        'id', NEW.id,
        'channel_id', NEW.channel_id,
        'sender_id', NEW.sender_id,
        'type', NEW.type,
        'content', NEW.content,
        'metadata', NEW.metadata,
        'custom_type', NEW.custom_type,
        'client_msg_id', NEW.client_msg_id,
        'parent_id', NEW.parent_id,
        'created_at', NEW.created_at,
        'channel_type', (SELECT c.type FROM channels c WHERE c.id = NEW.channel_id)
    )::text;

    -- Account for channel name length in the total NOTIFY size
    IF octet_length(full_payload) + octet_length(channel_name) <= 7900 THEN
        payload := full_payload;
    ELSE
        -- Truncated payload uses only fixed-size fields + 100 chars of content
        payload := json_build_object(
            'id', NEW.id,
            'channel_id', NEW.channel_id,
            'sender_id', NEW.sender_id,
            'type', NEW.type,
            'content', left(NEW.content, 100),
            'metadata', '{}'::jsonb,
            'custom_type', NEW.custom_type,
            'client_msg_id', NEW.client_msg_id,
            'parent_id', NEW.parent_id,
            'created_at', NEW.created_at,
            'channel_type', (SELECT c.type FROM channels c WHERE c.id = NEW.channel_id),
            'truncated', true
        )::text;
    END IF;

    PERFORM pg_notify(channel_name, payload);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_message_notify
    AFTER INSERT ON messages
    FOR EACH ROW EXECUTE FUNCTION notify_new_message();

-- Membership change notification (gateway updates in-memory auth state)
CREATE OR REPLACE FUNCTION notify_membership_change() RETURNS TRIGGER AS $$
BEGIN
    PERFORM pg_notify(
        'membership_' || COALESCE(NEW.channel_id, OLD.channel_id),
        json_build_object(
            'channel_id', COALESCE(NEW.channel_id, OLD.channel_id),
            'user_id', COALESCE(NEW.user_id, OLD.user_id),
            'action', CASE
                WHEN TG_OP = 'INSERT' THEN 'joined'
                WHEN TG_OP = 'DELETE' THEN 'left'
                WHEN NEW.left_at IS NOT NULL AND OLD.left_at IS NULL THEN 'left'
                ELSE 'updated'
            END,
            'role', COALESCE(NEW.role, OLD.role)
        )::text
    );
    RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_membership_notify
    AFTER INSERT OR UPDATE OR DELETE ON channel_participants
    FOR EACH ROW EXECUTE FUNCTION notify_membership_change();
