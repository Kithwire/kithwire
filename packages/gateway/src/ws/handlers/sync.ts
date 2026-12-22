import type { SyncRequestFrame, SyncResponseFrame } from "@kithwire/chat-core";
import { Effect } from "effect";
import type { MessageWithAttachments } from "../../db/message-row";
import { MessageRepository } from "../../db/messages";
import {
  attachmentFrame,
  storedContent,
  storedMetadata,
} from "../../fanout/message-frames";
import { RateLimiters } from "../../rate-limit/rate-limiters";
import { ObjectStorage } from "../../s3/object-storage";
import {
  type UserProfile,
  UserProfiles,
} from "../../user-profile/user-profiles";
import type { Connection } from "../connection";
import { refOf } from "../protocol-errors";
import { requireWithinRateLimit } from "./guards";

type SyncedMessage = SyncResponseFrame["messages"][number];

// One sync reads at most 100 channels of 100 messages: these bound how many
// profile reads and presignings run at once for it.
const PROFILE_READS_IN_FLIGHT = 8;
const PRESIGNS_IN_FLIGHT = 16;

// A stored message as a sync.response entry.
const syncedMessage = (
  row: MessageWithAttachments,
  sender: UserProfile,
  attachments: SyncedMessage["attachments"],
): SyncedMessage => ({
  id: row.id,
  channel_id: row.channel_id,
  sender_id: row.sender_id,
  type: row.type,
  content: storedContent(row.content),
  metadata: storedMetadata(row.metadata),
  custom_type: row.custom_type,
  client_msg_id: row.client_msg_id,
  parent_id: row.parent_id,
  created_at: row.created_at.toISOString(),
  sender,
  attachments,
});

// The profile of every distinct sender, read once each.
const makeSenderProfiles = Effect.gen(function* () {
  const profiles = yield* UserProfiles;
  return Effect.fn("SyncHandler.senderProfiles")(function* (
    rows: ReadonlyArray<MessageWithAttachments>,
    applicationId: string,
  ) {
    const senders = [...new Set(rows.map((row) => row.sender_id))];
    return new Map(
      yield* Effect.forEach(
        senders,
        (id) =>
          Effect.map(
            profiles.getProfile(id, applicationId),
            (profile) => [id, profile] as const,
          ),
        { concurrency: PROFILE_READS_IN_FLIGHT },
      ),
    );
  });
});

// Download URLs for the attachments of the rows that have any.
const makeAttachmentUrls = Effect.gen(function* () {
  const objectStorage = yield* ObjectStorage;
  const withDownloadUrls = (row: MessageWithAttachments) =>
    Effect.forEach(row.attachments, (file) =>
      Effect.map(objectStorage.presignGet(file.storage_key), (url) =>
        attachmentFrame(file, url),
      ),
    );
  return (rows: ReadonlyArray<MessageWithAttachments>) =>
    Effect.map(
      Effect.forEach(
        rows.filter((row) => row.attachments.length > 0),
        (row) =>
          Effect.map(withDownloadUrls(row), (files) => [row, files] as const),
        { concurrency: PRESIGNS_IN_FLIGHT },
      ),
      (entries) => new Map(entries),
    );
});

// The channels of a request, each once, with the cursor it names last.
const cursorsOf = (frame: SyncRequestFrame) => [
  ...new Map(
    frame.channels.map((entry) => [entry.channel_id, entry.last_msg_id]),
  ),
];

// Answers a client's catch-up request with the messages it missed in each
// channel; the dispatcher has already removed the channels it may not read.
export const makeSyncHandler = Effect.gen(function* () {
  const messages = yield* MessageRepository;
  const limits = yield* RateLimiters;
  const senderProfiles = yield* makeSenderProfiles;
  const attachmentUrls = yield* makeAttachmentUrls;

  return Effect.fn("SyncHandler.request")(function* (
    connection: Connection,
    frame: SyncRequestFrame,
  ) {
    const cursors = cursorsOf(frame);
    yield* requireWithinRateLimit(
      limits.sync(connection.principal, cursors.length),
      refOf(frame),
    );
    const batches = yield* messages.sync(
      cursors.map(([channelId, lastMsgId]) => ({ channelId, lastMsgId })),
    );
    const rows = [...batches.values()].flatMap((batch) => batch.messages);
    const senders = yield* senderProfiles(
      rows,
      connection.principal.applicationId,
    );
    const attachments = yield* attachmentUrls(rows);
    for (const [channelId] of cursors) {
      const batch = batches.get(channelId);
      if (!batch)
        return yield* Effect.die(
          new Error(`sync returned no batch for channel ${channelId}`),
        );
      yield* connection.send({
        type: "sync.response",
        channel_id: channelId,
        messages: batch.messages.map((row) =>
          syncedMessage(
            row,
            // Every sender of these rows was read above.
            senders.get(row.sender_id)!,
            attachments.get(row) ?? [],
          ),
        ),
        has_more: batch.hasMore,
      });
    }
  });
});
