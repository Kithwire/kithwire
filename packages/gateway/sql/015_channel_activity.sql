-- when each Channel last received a Message, for the Admin API's
-- "last activity" order. The outbox dispatcher (src/fanout/message-outbox.ts)
-- upserts it once per Channel per claimed batch, inside the statement that
-- already claims, deletes and announces the batch, so a send stays at two
-- statements and takes no lock on `channels`. Only Message creation counts:
-- edits, Card Actions and deletions leave it unchanged, and it never moves
-- backwards. It is a sort key, never an authorization or delivery input.
CREATE TABLE channel_activity (
  channel_id UUID PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  application_id VARCHAR(64) NOT NULL,
  last_message_at TIMESTAMPTZ NOT NULL
);

-- An Application's Channels, most recently active first (keyset pages).
CREATE INDEX channel_activity_application_recent
  ON channel_activity (application_id, last_message_at DESC, channel_id);

-- Every Message ever created counts, including those deleted since: the
-- dispatcher records creation the same way. One index probe per Channel
-- through idx_messages_channel_id (channel_id, id), never an aggregate over
-- all of `messages` (the (channel_id, created_at, id) index skips deleted
-- Messages). The newest Message by id stands for the newest by creation time:
-- ids are assigned at insert, within milliseconds of created_at, which is
-- precise enough for a sort key. Messages that gateways still running the
-- previous release dispatch after this snapshot are not recorded; their
-- Channels sort by this time until their next Message.
INSERT INTO channel_activity (channel_id, application_id, last_message_at)
SELECT c.id, c.application_id, m.created_at
FROM channels c
CROSS JOIN LATERAL (
  SELECT created_at FROM messages
  WHERE channel_id = c.id
  ORDER BY id DESC
  LIMIT 1
) m;
