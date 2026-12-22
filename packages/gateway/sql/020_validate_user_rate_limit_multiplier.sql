-- Validates migration 019's range check on the rows users held before it.
-- VALIDATE CONSTRAINT scans the table under SHARE UPDATE EXCLUSIVE, which
-- reads and writes of users do not wait for; the migration runner commits
-- each file on its own, so 019's ACCESS EXCLUSIVE lock is already released.
ALTER TABLE users VALIDATE CONSTRAINT users_rate_limit_multiplier_check;
