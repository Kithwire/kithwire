-- signed, durable webhooks replace the unsigned, in-memory POST to
-- applications.push_url.
ALTER TABLE applications DROP COLUMN push_url;

-- An Application's webhook endpoints. The signing secret must be recoverable
-- to sign each delivery, so it is stored sealed (AES-256-GCM) under a key
-- derived from the session signing key `secret_kid` (src/webhooks/secrets.ts);
-- the Admin API answers it once, at creation and on roll.
CREATE TABLE webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id VARCHAR(64) NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  url TEXT NOT NULL CHECK (char_length(url) BETWEEN 1 AND 2048),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 200),
  events TEXT[] NOT NULL CHECK (
    cardinality(events) > 0 AND events <@ ARRAY[
      'message.new', 'message.updated', 'message.deleted',
      'card.actioned', 'participant.joined', 'participant.left']),
  enabled BOOLEAN NOT NULL DEFAULT true,
  -- Message bodies, custom metadata and attachment names leave Kithwire only
  -- when this is set, which needs Content-read authority (messages.read).
  include_content BOOLEAN NOT NULL DEFAULT false,
  secret_kid TEXT NOT NULL,
  secret_sealed TEXT NOT NULL,
  -- `operator:<id>` or `api_key:<id>`.
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  secret_rolled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Counts the changes of what a request is built from (URL, events, enabled,
  -- include_content, secret). A delivery claimed under an earlier generation
  -- is given back instead of sent (WebhookDeliveryRepository.handoff).
  generation INT NOT NULL DEFAULT 1,
  -- Counts the times include_content was turned on. Content is stored for,
  -- and sent to, an endpoint only under the grant it was recorded under:
  -- turning content off and on again does not release what was recorded
  -- before (webhook_deliveries.content_grant).
  content_grant INT NOT NULL DEFAULT 1,
  -- Counts the times the endpoint was enabled again after a disable. An
  -- event is owed to an endpoint only under the grant it was recorded under:
  -- disabling and enabling again before the event is expanded drops it.
  enable_grant INT NOT NULL DEFAULT 1
);
CREATE INDEX webhook_endpoints_application
  ON webhook_endpoints (application_id, created_at DESC, id DESC);

-- A change that has happened, waiting to become deliveries: one row per
-- change, whatever the number of endpoints. The outbox dispatcher's claim
-- statement writes it for Messages (src/fanout/message-outbox.ts), a trigger
-- in the changing transaction for Card Actions and membership; nothing is
-- written when no enabled endpoint of the Application subscribes to the type.
-- The delivery worker turns each row into one webhook_deliveries row per
-- endpoint that is owed it and deletes it, in one statement
-- (WebhookDeliveryRepository.expand): that work is proportional to the
-- endpoints, so it stays out of the dispatcher's announce statement.
-- `data` is what every endpoint gets; `content` is merged over it for an
-- endpoint owed content, and is NULL when no endpoint asked for content.
-- No foreign keys: the dispatcher inserts here under its 1 s lock_timeout.
CREATE TABLE webhook_events (
  seq BIGSERIAL PRIMARY KEY,
  event_id UUID NOT NULL,
  application_id VARCHAR(64) NOT NULL,
  event_type TEXT NOT NULL,
  channel_id UUID,
  data JSONB NOT NULL,
  content JSONB,
  -- Who is owed the event: as `<id>:<enable_grant>`, the endpoints the
  -- recording statement saw enabled and subscribed to its type, and, as
  -- `<id>:<content_grant>`, those of them it saw taking content. What
  -- commits after the recording does not widen either (webhook_interest).
  endpoints TEXT[] NOT NULL,
  readers TEXT[] NOT NULL DEFAULT '{}',
  -- When the event happened, as receivers see it (a Message event's is its
  -- outbox entry's), and when it was recorded here: the expansion backlog's
  -- age is read from the second.
  event_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
) WITH (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 1000
);

-- One row per event and endpoint owed it: the durable delivery intent and its
-- history. `event_id` is shared by the rows of one event and is what a
-- receiver deduplicates on. `data` is the event as recorded for this
-- endpoint; a row of an endpoint that was not owed content never holds any.
--
-- While pending, `next_attempt_at` is when the delivery is due: its recording
-- time at first, then the claim's lease or the retry time, all on the clock
-- of the gateway that wrote it. `claim_token` names the one claim that may
-- settle the row: a redelivery, an expiry or a later claim replaces it, so a
-- request that outlived its claim changes nothing. `queued_at` is when the
-- row last became pending and `completed_at` when it was delivered or given
-- up on; retention counts from those (WebhookDeliveryRepository.expire,
-- .prune).
--
-- No foreign key to webhook_endpoints: a deleted endpoint's rows are never
-- claimed (the claim starts from the endpoints) and leave with retention.
CREATE TABLE webhook_deliveries (
  id BIGSERIAL PRIMARY KEY,
  endpoint_id UUID NOT NULL,
  application_id VARCHAR(64) NOT NULL,
  event_id UUID NOT NULL,
  event_type TEXT NOT NULL,
  channel_id UUID,
  data JSONB NOT NULL,
  -- The endpoint's content grant `data` holds content under; NULL when it
  -- holds none. Content is sent only while the grant is still the
  -- endpoint's.
  content_grant INT,
  event_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
  attempts INT NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  claim_token UUID,
  -- When the last request was started.
  last_attempt_at TIMESTAMPTZ,
  response_status INT,
  -- A failure class such as `timeout` or `http_status`, or `expired` for a
  -- delivery given up on by age; never a body.
  last_error TEXT,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
) WITH (
  autovacuum_vacuum_scale_factor = 0,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0,
  autovacuum_analyze_threshold = 1000
);
-- What the delivery worker claims: each enabled endpoint's due rows, oldest
-- due first, a bounded number per endpoint, so one endpoint's backlog is not
-- in front of another's.
CREATE INDEX webhook_deliveries_due
  ON webhook_deliveries (endpoint_id, next_attempt_at, id) WHERE status = 'pending';
-- An endpoint's deliveries, newest first (Admin API, Console).
CREATE INDEX webhook_deliveries_endpoint ON webhook_deliveries (endpoint_id, id DESC);
-- Retention: what has waited too long, and what was completed long ago.
CREATE INDEX webhook_deliveries_waiting
  ON webhook_deliveries (queued_at) WHERE status = 'pending';
CREATE INDEX webhook_deliveries_completed
  ON webhook_deliveries (completed_at) WHERE status <> 'pending';

-- A Message as webhook data. Routing fields always; the body, custom metadata
-- and attachment names only with content. Total over any snapshot: the
-- dispatcher calls it inside its claim statement (once per outbox row, twice
-- when an endpoint asks for content), where an error would hold back the
-- whole batch.
CREATE FUNCTION webhook_message(snapshot jsonb, with_content boolean)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
      'id', snapshot->'id', 'channel_id', snapshot->'channel_id',
      'sender_id', snapshot->'sender_id', 'type', snapshot->'type',
      'custom_type', snapshot->'custom_type', 'parent_id', snapshot->'parent_id',
      'client_msg_id', snapshot->'client_msg_id',
      'created_at', snapshot->'created_at', 'updated_at', snapshot->'updated_at')
    || CASE WHEN with_content THEN jsonb_build_object(
      'content', snapshot->'content',
      'metadata', COALESCE(snapshot->'metadata', '{}'::jsonb),
      'attachments', CASE WHEN snapshot->>'type' = 'file' THEN COALESCE((
          SELECT jsonb_agg(jsonb_build_object('id', a.id, 'file_name', a.file_name,
            'mime_type', a.mime_type, 'file_size', a.file_size) ORDER BY a.id)
          FROM attachments a
          WHERE a.message_id = (snapshot->>'id')::bigint), '[]'::jsonb)
        ELSE '[]'::jsonb END)
      ELSE '{}'::jsonb END
$$;

-- A Message event's id, fixed by its outbox row. The dispatcher commits
-- asynchronously: when a crash loses a dispatch, the row is still
-- there, is dispatched again and records the same event, so a receiver that
-- already got it recognises the repeat. A version 8 (custom) UUID.
CREATE FUNCTION webhook_event_id(outbox_id bigint) RETURNS uuid
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT overlay(overlay(md5('kithwire.message_outbox.' || outbox_id)
    PLACING '8' FROM 13) PLACING '8' FROM 17)::uuid
$$;

-- The webhook event a message outbox row stands for.
CREATE FUNCTION webhook_message_event(kind text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE kind WHEN 'inserted' THEN 'message.new'
    WHEN 'updated' THEN 'message.updated' ELSE 'message.deleted' END
$$;

-- The endpoints of the Application that are enabled and subscribe to `kind`,
-- as `<id>:<enable_grant>`, and, as `<id>:<content_grant>`, those of them
-- that take content, as the
-- calling statement's snapshot sees them: what decides whether a change is
-- recorded at all, with its content, and who is owed it. The snapshot is the
-- subscription boundary: an endpoint change that commits after it
-- does not reach the event, whatever the clocks say.
CREATE FUNCTION webhook_interest(app text, kind text)
RETURNS TABLE (endpoints text[], readers text[]) LANGUAGE sql STABLE AS $$
  SELECT COALESCE(array_agg(e.id::text || ':' || e.enable_grant ORDER BY e.id), '{}'),
    COALESCE(array_agg(e.id::text || ':' || e.content_grant ORDER BY e.id)
      FILTER (WHERE e.include_content), '{}')
  FROM webhook_endpoints e
  WHERE e.application_id = app AND e.enabled AND kind = ANY (e.events)
$$;

-- Records one event in the transaction that makes the change: once, whatever
-- the number of gateways and endpoints. `routing` goes to every endpoint;
-- `content` (NULL when no endpoint asks for content) is merged over it only
-- for endpoints owed content. `interest` is what webhook_interest answered
-- the caller. Message events are recorded by the outbox dispatcher instead
-- (src/fanout/message-outbox.ts), from rows this same way durable.
CREATE FUNCTION enqueue_webhook_event(
  app text, kind text, channel uuid, routing jsonb, content jsonb,
  endpoints text[], readers text[]
) RETURNS void LANGUAGE sql AS $$
  INSERT INTO webhook_events
    (event_id, application_id, event_type, channel_id, data, content, endpoints, readers, event_at)
  SELECT gen_random_uuid(), app, kind, channel,
    jsonb_build_object('channel_id', channel, 'channel_type', c.type) || routing,
    content, endpoints, readers, clock_timestamp()
  FROM channels c WHERE c.id = channel
$$;

-- Membership: the lane-0 notification as before, plus the webhook events.
CREATE OR REPLACE FUNCTION notify_membership_change() RETURNS TRIGGER AS $$
DECLARE
  app text := COALESCE(NEW.application_id, OLD.application_id);
  channel uuid := COALESCE(NEW.channel_id, OLD.channel_id);
  member text := COALESCE(NEW.user_id, OLD.user_id);
  change text := CASE WHEN TG_OP = 'DELETE' THEN 'left'
    WHEN TG_OP = 'INSERT' OR (NEW.left_at IS NULL AND OLD.left_at IS NOT NULL) THEN 'joined'
    WHEN NEW.left_at IS NOT NULL AND OLD.left_at IS NULL THEN 'left' ELSE 'updated' END;
  interest record;
BEGIN
  PERFORM pg_notify('kithwire_membership', json_build_object(
    'application_id', app,
    'channel_id', channel,
    'user_id', member,
    'joined_at', COALESCE(NEW.joined_at, OLD.joined_at),
    'action', change,
    'role', COALESCE(NEW.role, OLD.role))::text);
  PERFORM pg_notify('kithwire_control', json_build_object(
    'app', app, 'channel_id', channel)::text);
  IF change NOT IN ('joined', 'left') THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  SELECT * INTO interest FROM webhook_interest(app, 'participant.' || change);
  IF cardinality(interest.endpoints) = 0 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  PERFORM enqueue_webhook_event(app, 'participant.' || change, channel,
    CASE WHEN change = 'joined'
      THEN jsonb_build_object('user_id', member, 'role', NEW.role, 'joined_at', NEW.joined_at)
      ELSE jsonb_build_object('user_id', member) END,
    NULL, interest.endpoints, '{}');
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

-- How many Card Actions a card records; 0 for anything that is not a list.
CREATE FUNCTION card_action_count(metadata jsonb) RETURNS int
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(metadata->'_actions') = 'array'
    THEN jsonb_array_length(metadata->'_actions') ELSE 0 END
$$;

-- A Card Action is an append to the card's metadata._actions
-- (MessageRepository.appendCardAction); its event is recorded with it. The
-- card as it stands after the action goes along, so a receiver needs no state
-- of its own: `sequence` is the action's position on the card, 1 for the
-- first answer.
CREATE FUNCTION enqueue_card_action_webhook() RETURNS TRIGGER AS $$
DECLARE
  snapshot jsonb := to_jsonb(NEW) - 'search_vector';
  acted jsonb := NEW.metadata->'_actions'->-1;
  app text;
  interest record;
BEGIN
  SELECT c.application_id INTO app FROM channels c WHERE c.id = NEW.channel_id;
  SELECT * INTO interest FROM webhook_interest(app, 'card.actioned');
  IF cardinality(interest.endpoints) = 0 THEN
    RETURN NEW;
  END IF;
  PERFORM enqueue_webhook_event(app, 'card.actioned', NEW.channel_id,
    jsonb_build_object('message', webhook_message(snapshot, false),
      'user_id', acted->'user_id', 'at', acted->'at',
      'sequence', card_action_count(NEW.metadata)),
    CASE WHEN cardinality(interest.readers) > 0 THEN
      jsonb_build_object('message', webhook_message(snapshot, true),
        'action', acted->'action', 'data', acted->'data') END,
    interest.endpoints, interest.readers);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_card_action_webhook AFTER UPDATE OF metadata ON messages
  FOR EACH ROW WHEN (
    NEW.type = 'custom' AND NOT NEW.is_deleted AND
    card_action_count(NEW.metadata) > card_action_count(OLD.metadata))
  EXECUTE FUNCTION enqueue_card_action_webhook();
