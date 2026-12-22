-- Search within a channel (db/message-queries.ts `search`) filtered the
-- channel and recomputed to_tsvector for every message of its history: the
-- planner took a channel index and left idx_messages_fts unused, so a search
-- cost time linear in the channel's history. A stored vector and one GIN
-- index over (channel_id, search_vector) let one index scan find the
-- channel's matches. The expression and text-search configuration are the
-- ones the search has always used, so results and order do not change.
--
-- Deployment: btree_gin (a contrib module, trusted since PostgreSQL 13) lets
-- GIN index the uuid channel_id. The migration role must be able to create it
-- (CREATE on the database, or a superuser); without it this migration fails,
-- never the gateway at runtime. Adding a stored column rewrites `messages`
-- and builds the index under an ACCESS EXCLUSIVE lock held until the
-- migration commits (the runner is transactional, so no CONCURRENTLY):
-- sends and reads of messages wait for it. Plan a window sized to the table.
CREATE EXTENSION IF NOT EXISTS btree_gin;

ALTER TABLE messages ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('english', COALESCE(content, ''))) STORED;

CREATE INDEX idx_messages_search ON messages USING GIN (channel_id, search_vector);

DROP INDEX idx_messages_fts;
