-- One row per presigned upload (POST /channels/:id/uploads): who may attach
-- the object PUT to storage_key, to which Channel, and what it must be. A
-- file message consumes its reservations in the transaction that stores it,
-- so an upload is attached at most once, only by the user that reserved it,
-- and with the size and type recorded here rather than what the message
-- claims.
--
-- storage_key is where the presigned PUT writes, and stays writable until
-- that URL expires. A message therefore never names it in `attachments`: the
-- gateway copies the object to a key of its own first (`copies`, one per
-- attempt to attach) and the attachment row names the copy.
--
-- The row outlives its consumption: the gateway's cleanup deletes it, with
-- the upload object and every copy no attachment names, once it has expired
-- (s3/upload-cleanup.ts).
CREATE TABLE upload_reservations (
  storage_key TEXT PRIMARY KEY,
  application_id VARCHAR(64) NOT NULL,
  channel_id UUID NOT NULL,
  user_id VARCHAR(128) NOT NULL,
  -- What the presigned PUT was granted for: the signed Content-Length, and
  -- the type storage serves the key's extension as (validation/upload-policy.ts).
  file_size BIGINT NOT NULL CHECK (file_size > 0),
  mime_type VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  -- Every key the gateway has copied, or was about to copy, the upload to.
  -- Recorded before the copy, so no copy exists that cleanup cannot find.
  copies TEXT[] NOT NULL DEFAULT '{}',
  -- Set when storage refused to delete one of this row's objects: how often,
  -- and when cleanup tries again.
  cleanup_attempts INTEGER NOT NULL DEFAULT 0,
  cleanup_retry_at TIMESTAMPTZ,
  FOREIGN KEY (channel_id, application_id) REFERENCES channels(id, application_id),
  FOREIGN KEY (application_id, user_id) REFERENCES users(application_id, id)
);

-- A user's pending reservations: the budget every presign counts.
CREATE INDEX upload_reservations_pending_user
  ON upload_reservations (application_id, user_id)
  WHERE consumed_at IS NULL;

-- Cleanup claims the oldest expired reservations first, consumed or not.
CREATE INDEX upload_reservations_expiry ON upload_reservations (expires_at);

-- Cleanup deletes no object an attachment names.
CREATE INDEX attachments_storage_key ON attachments (storage_key);
