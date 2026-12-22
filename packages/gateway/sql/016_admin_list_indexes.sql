-- The Admin API's lists (spec 2026-10-12-console). Each index serves one keyset
-- page that would otherwise scan every row of an Application or of the table.

-- Channels newest first (`sort=created`, and Channels without Messages after
-- the active ones under `sort=last_activity`).
CREATE INDEX channels_application_created
  ON channels (application_id, created_at DESC, id DESC);

-- A User's Sessions newest first, revoked ones included: sessions_user_idx
-- covers only unrevoked Sessions, and sessions has no other index to the user.
CREATE INDEX sessions_user_created
  ON sessions (application_id, user_id, created_at DESC, id DESC);

-- User search is a case-insensitive prefix of the id or the nickname, typed
-- one character at a time in the Console. text_pattern_ops lets LIKE 'abc%'
-- use a range scan whatever the database collation is.
CREATE INDEX users_id_prefix
  ON users (application_id, lower(id) text_pattern_ops);
CREATE INDEX users_nickname_prefix
  ON users (application_id, lower(nickname) text_pattern_ops);
