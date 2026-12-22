-- Message retrieval (primary query path: load history, reconnection replay)
CREATE INDEX idx_messages_channel_id ON messages (channel_id, id);

-- Full-text search within a channel (partial: only non-null content)
CREATE INDEX idx_messages_fts ON messages USING GIN (to_tsvector('english', COALESCE(content, '')))
    WHERE content IS NOT NULL;

-- Channel queries
CREATE INDEX idx_channels_type_status ON channels (type, status);

-- Inbox query: find all channels for a user
CREATE INDEX idx_participants_user_id ON channel_participants (user_id) WHERE left_at IS NULL;

-- Unread count computation
CREATE INDEX idx_read_receipts_channel ON read_receipts (channel_id, last_read_msg_id);
