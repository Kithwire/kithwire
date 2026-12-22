import { METADATA_MAX_BYTES } from "@kithwire/chat-core";

/** The adapter's own activity label length; the gateway allows STREAM_ACTIVITY_LABEL_MAX. */
export const LABEL_CAP = 120;

/** What the adapter lets metadata grow to: METADATA_MAX_BYTES less room for the envelope. */
export const METADATA_BUDGET_BYTES = METADATA_MAX_BYTES - 1240;
