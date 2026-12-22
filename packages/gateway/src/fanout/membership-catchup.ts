import { Effect } from "effect";
import { MessageRepository } from "../db/messages";
import { UserProfiles } from "../user-profile/user-profiles";
import { Connections } from "../ws/connections";
import { makeAttachmentFrames } from "./attachment-frames";
import { insertedFromRow, messageNewFrame } from "./message-frames";
import { logFailureCause } from "../observability/failure-cause";

// Only explicit membership notifications carry a join cursor. Initial setup
// and its membership recheck leave catch-up to the client's normal sync.
export const watchMembershipCatchup = Effect.gen(function* () {
  const connections = yield* Connections;
  const messages = yield* MessageRepository;
  const profiles = yield* UserProfiles;
  const attachmentFrames = yield* makeAttachmentFrames;
  yield* connections.watchChannelJoins(
    (applicationId, channelId, joined, joinedAt) =>
      Effect.gen(function* () {
        if (joinedAt === undefined) return;
        const batch = yield* messages.sinceJoin(channelId, joinedAt);
        if (batch.hasMore) {
          yield* Effect.logWarning(
            "Membership message catch-up exceeded window cap",
            {
              channelId,
              joinedAt,
              recipients: joined.length,
            },
          );
          return yield* connections.requestRecipientsSync(channelId, joined);
        }
        const senders = new Map(
          yield* Effect.forEach(
            [...new Set(batch.messages.map((row) => row.sender_id))],
            (id) =>
              profiles
                .getProfile(id, applicationId)
                .pipe(Effect.map((profile) => [id, profile] as const)),
            { concurrency: 8 },
          ),
        );
        for (const row of batch.messages) {
          // The frame carries no channel_type.
          const message = insertedFromRow(row, "");
          const files = yield* attachmentFrames(message, row.attachments);
          yield* connections.deliverToRecipients(
            channelId,
            joined,
            messageNewFrame(message, senders.get(row.sender_id)!, files),
          );
        }
      }).pipe(
        Effect.catchCause((cause) =>
          logFailureCause("Membership message catch-up failed", cause).pipe(
            Effect.andThen(
              connections.requestRecipientsSync(channelId, joined),
            ),
          ),
        ),
      ),
  );
});
