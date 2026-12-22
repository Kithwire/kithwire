-- End-user inbox list (GET /chat/v1/channels) and unread summary
-- (GET /chat/v1/channels/unread).

-- Active memberships of one user in one Application, covering is_admin and
-- joined_at so inbox scans stay index-only.
CREATE INDEX idx_participants_app_user_active
  ON channel_participants (application_id, user_id, channel_id)
  INCLUDE (is_admin, joined_at)
  WHERE left_at IS NULL;

-- Newest non-deleted message per channel and bounded unread count window,
-- covering created_at, sender_id, and type so neither probes the heap.
CREATE INDEX idx_messages_channel_active_latest
  ON messages (channel_id, id DESC)
  INCLUDE (created_at, sender_id, type)
  WHERE NOT is_deleted;
