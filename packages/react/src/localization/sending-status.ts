import type { SendingStatus } from "@kithwire/chat-core";
import type { ChatStringSet } from "./types";

/** The string-set entry that names each sending status. */
export const SENDING_STATUS_TEXT: Record<
  SendingStatus,
  keyof Pick<ChatStringSet, "SENDING" | "SENT" | "FAILED">
> = { pending: "SENDING", sent: "SENT", failed: "FAILED" };
