-- A client_msg_id is one sender's retry key within one channel. A global key
-- let any member who saw an id (a Stream's stream_id becomes the final
-- message's client_msg_id) claim it first and block the owner's insert.
-- MessageRepository.insert maps a violation of this key to a duplicate.
ALTER TABLE messages DROP CONSTRAINT messages_client_msg_id_key;
ALTER TABLE messages ADD CONSTRAINT messages_client_msg_id_key
  UNIQUE (channel_id, sender_id, client_msg_id);

-- Attachments are read by message id on every history page, sync and fan-out.
CREATE INDEX attachments_message_id_idx ON attachments (message_id);
