-- Channels
CREATE TABLE channels (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type            VARCHAR(64) NOT NULL,
    status          VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'archived')),
    metadata        JSONB DEFAULT '{}',
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Channel participants
CREATE TABLE channel_participants (
    channel_id      UUID NOT NULL REFERENCES channels(id),
    user_id         VARCHAR(128) NOT NULL,
    role            VARCHAR(64) NOT NULL,
    metadata        JSONB DEFAULT '{}',
    joined_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    left_at         TIMESTAMPTZ,
    PRIMARY KEY (channel_id, user_id)
);

-- Messages
CREATE TABLE messages (
    id              BIGSERIAL PRIMARY KEY,
    channel_id      UUID NOT NULL REFERENCES channels(id),
    sender_id       VARCHAR(128) NOT NULL,
    type            VARCHAR(20) NOT NULL DEFAULT 'text' CHECK (type IN ('text', 'file', 'system', 'custom')),
    content         TEXT,
    metadata        JSONB DEFAULT '{}',
    custom_type     VARCHAR(64),
    client_msg_id   UUID NOT NULL UNIQUE,
    parent_id       BIGINT REFERENCES messages(id),
    is_deleted      BOOLEAN NOT NULL DEFAULT FALSE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Read receipts
CREATE TABLE read_receipts (
    channel_id          UUID NOT NULL REFERENCES channels(id),
    user_id             VARCHAR(128) NOT NULL,
    last_read_msg_id    BIGINT NOT NULL REFERENCES messages(id),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (channel_id, user_id)
);

-- Attachments
CREATE TABLE attachments (
    id              BIGSERIAL PRIMARY KEY,
    message_id      BIGINT NOT NULL REFERENCES messages(id),
    storage_key     TEXT NOT NULL,
    file_name       TEXT NOT NULL,
    mime_type       VARCHAR(128) NOT NULL,
    file_size       BIGINT NOT NULL,
    thumbnail_key   TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
