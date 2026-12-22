-- Every channel and participant names its application: the gateway never
-- falls back to the 'default' application (#64), so neither does an INSERT.
ALTER TABLE channels ALTER COLUMN application_id DROP DEFAULT;
ALTER TABLE channel_participants ALTER COLUMN application_id DROP DEFAULT;
