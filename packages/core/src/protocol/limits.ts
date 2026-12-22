// The limits the gateway enforces (validation/schemas.ts, db/message-batches.ts,
// config.ts import them from here) and clients stay within.

/** Most channels one `sync.request` may list. */
export const SYNC_BATCH_MAX = 100;

/** Largest page `GET /channels/:id/messages` returns. */
export const MESSAGE_PAGE_MAX = 100;

/** Default page size `GET /channels` returns. */
export const CHANNEL_LIST_PAGE_DEFAULT = 25;

/** Largest page `GET /channels` returns. */
export const CHANNEL_LIST_PAGE_MAX = 50;

/** Highest exact per-channel unread count returned before capping (`99+`). */
export const CHANNEL_UNREAD_CAP = 99;

/** Default silence after which a Stream ends (`WS_STREAM_EXPIRY_MS`). */
export const DEFAULT_STREAM_IDLE_MS = 60_000;

/** Longest message content, in code points (JSON Schema `maxLength`). */
export const MESSAGE_CONTENT_MAX = 5000;

/** Largest serialized `metadata` or Card Action `data`, in UTF-8 bytes. */
export const METADATA_MAX_BYTES = 10_240;

/** Longest `text` snapshot of a `text` Stream. */
export const STREAM_TEXT_MAX = 5000;

/** Longest `text` snapshot of a `reasoning` Stream. */
export const STREAM_REASONING_MAX = 8000;

/** Most items in an `activity` Stream snapshot. */
export const STREAM_ACTIVITY_MAX_ITEMS = 20;

/** Longest activity item `id` (and `tool_call_id`). */
export const STREAM_ACTIVITY_ID_MAX = 128;

/** Longest activity item `label`. */
export const STREAM_ACTIVITY_LABEL_MAX = 1024;

/** Deepest nesting of objects and arrays in `metadata` or Card Action `data`. */
export const METADATA_MAX_DEPTH = 32;

/** Longest `ref` of a client frame, in code points. */
export const REF_MAX = 128;

/** Longest `custom_type` of a sent message, in code points. */
export const CUSTOM_TYPE_MAX = 64;

/**
 * Largest client frame, in UTF-8 bytes: the gateway's default
 * `WS_MAX_PAYLOAD_BYTES`, past which it closes the socket (1009) before it
 * reads the frame.
 */
export const CLIENT_FRAME_MAX_BYTES = 65_536;
