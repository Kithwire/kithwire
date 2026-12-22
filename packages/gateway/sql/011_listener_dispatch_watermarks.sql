-- One bounded record per channel, retained after its outbox has drained.
-- Dispatch deletes and NOTIFY commit together; track that boundary,
-- not message.updated_at or the outbox's pre-commit enqueue time.
CREATE TABLE channel_dispatch_watermarks (
    channel_id UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    dispatched_at TIMESTAMPTZ NOT NULL,
    dispatch_xid xid8 NOT NULL
);

CREATE FUNCTION record_message_dispatch() RETURNS TRIGGER AS $$
BEGIN
    INSERT INTO channel_dispatch_watermarks(channel_id, dispatched_at, dispatch_xid)
    SELECT DISTINCT d.channel_id, statement_timestamp(), pg_current_xact_id()
    FROM dispatched_messages d JOIN channels c ON c.id = d.channel_id
    ORDER BY d.channel_id
    ON CONFLICT (channel_id) DO UPDATE SET
        dispatched_at = EXCLUDED.dispatched_at, dispatch_xid = EXCLUDED.dispatch_xid;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_message_dispatch_watermark AFTER DELETE ON message_outbox
    REFERENCING OLD TABLE AS dispatched_messages
    FOR EACH STATEMENT EXECUTE FUNCTION record_message_dispatch();
CREATE INDEX message_outbox_channel_idx ON message_outbox(channel_id);
