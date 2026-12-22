import fc from "fast-check";
import { orderMessages } from "../collection/message-order";
import { MESSAGE_TYPES, type Message } from "../types/message";

/** Strings a hostile or buggy sender could put in a URL field. */
export const arbitraryUrlText: fc.Arbitrary<string> = fc.oneof(
  fc.webUrl(),
  fc.constantFrom(
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "//evil.example/x",
    "https://trusted.example@evil.example/",
    "https://evil.example\\@trusted.example",
    "http://0x7f.1/",
    "/relative/path",
    "",
  ),
  fc.string({ maxLength: 20 }),
);

const json = fc.jsonValue({ maxDepth: 2 });
const date = fc.oneof(
  fc
    .integer({ min: 0, max: 3 * 24 * 60 })
    .map((minutes) =>
      new Date(Date.UTC(2026, 9, 3) + minutes * 60_000).toISOString(),
    ),
  fc.constantFrom("not a date", "", "2026-13-45T99:00:00Z", "0"),
);
const actionOption = fc.record({
  id: fc.constantFrom("approve", "reject", "approve"),
  label: fc.string({ maxLength: 8 }),
});
const activityItem = fc.record(
  {
    id: fc.constantFrom("a", "b", "a"),
    label: fc.string({ maxLength: 8 }),
    status: fc.constantFrom("pending", "running", "done", "error", "weird"),
    tool_call_id: fc.string({ maxLength: 4 }),
  },
  { requiredKeys: [] },
);

/** Metadata as any sender, Agent or older client might write it. */
export const arbitraryMetadata: fc.Arbitrary<Record<string, unknown>> = fc
  .record(
    {
      visible_to: fc.oneof(fc.array(fc.constantFrom("me", "bob")), json),
      _actions: fc.oneof(
        fc.array(
          fc.record(
            {
              user_id: fc.constantFrom("me", "bob"),
              action: fc.string({ maxLength: 6 }),
              data: json,
              at: date,
            },
            { requiredKeys: [] },
          ),
        ),
        json,
      ),
      stream: fc.oneof(
        fc.record(
          { text: fc.string(), reasoning: fc.string(), activity: json },
          { requiredKeys: [] },
        ),
        json,
      ),
      agent: fc.oneof(fc.boolean(), json),
      reasoning: fc.oneof(fc.string(), json),
      activity: fc.oneof(
        fc.array(activityItem, { maxLength: 3 }),
        fc.array(activityItem, { maxLength: 3 }).map((a) => JSON.stringify(a)),
        json,
      ),
      actions: fc.oneof(fc.array(actionOption, { maxLength: 4 }), json),
      url: fc.oneof(arbitraryUrlText, json),
      imageUrl: fc.oneof(arbitraryUrlText, json),
      title: fc.oneof(fc.string(), json),
      description: fc.oneof(fc.string(), json),
      body: fc.oneof(fc.string(), json),
      name: fc.oneof(fc.string(), json),
    },
    { requiredKeys: [] },
  )
  .chain((known) =>
    fc
      .dictionary(fc.string({ maxLength: 6 }), json, { maxKeys: 2 })
      .map((extra) => ({ ...extra, ...known })),
  );

const attachment = fc.record(
  {
    id: fc.oneof(fc.nat(5), fc.constant(undefined)),
    storageKey: fc.string({ maxLength: 8 }),
    fileName: fc.string({ maxLength: 12 }),
    mimeType: fc.constantFrom(
      "image/png",
      "video/mp4",
      "application/pdf",
      "IMAGE/JPEG",
      "",
      "weird",
    ),
    fileSize: fc.oneof(fc.nat(), fc.constant(-1), fc.double()),
    thumbnailKey: fc.string({ maxLength: 4 }),
    url: arbitraryUrlText,
  },
  // Older or broken rows miss fields the type declares.
  { requiredKeys: [] },
);

const fields = fc.record({
  senderId: fc.constantFrom("me", "bob", "agent"),
  type: fc.oneof(
    { weight: 6, arbitrary: fc.constantFrom(...MESSAGE_TYPES) },
    { weight: 1, arbitrary: fc.constantFrom("voice", "", "constructor") },
  ),
  content: fc.string({ maxLength: 40 }),
  metadata: arbitraryMetadata,
  customType: fc.option(
    fc.constantFrom(
      "link_preview",
      "link",
      "action_card",
      "action",
      "agent.input",
      "review.summary",
      "unregistered",
      "__proto__",
    ),
    { nil: undefined },
  ),
  parentId: fc.option(fc.nat(5), { nil: undefined }),
  isDeleted: fc.boolean(),
  createdAt: date,
  updatedAt: date,
  sendingStatus: fc.constantFrom("pending", "sent", "failed" as const),
  sender: fc.option(
    fc.record({
      userId: fc.string({ maxLength: 4 }),
      nickname: fc.string({ maxLength: 10 }),
      profileUrl: fc.option(arbitraryUrlText, { nil: undefined }),
    }),
    { nil: undefined },
  ),
  attachments: fc.option(fc.array(attachment, { maxLength: 3 }), {
    nil: undefined,
  }),
  unconfirmed: fc.boolean(),
});

/**
 * A channel's message list as the store holds it (unique ids and
 * clientMsgIds, confirmed ones ascending) whose contents are anything a
 * sender, an Agent or an older client could produce: unknown types, any
 * metadata, broken attachments, invalid dates, hostile URLs.
 */
export function arbitraryMessageList(
  channelId = "ch1",
  maxLength = 8,
): fc.Arbitrary<Message[]> {
  return fc.array(fields, { maxLength }).map((rows) =>
    orderMessages(
      rows.map(
        ({ unconfirmed, ...row }, index) =>
          ({
            ...row,
            id: unconfirmed ? 0 : index + 1,
            channelId,
            clientMsgId: `client-${index}`,
            sendingStatus: unconfirmed ? "pending" : row.sendingStatus,
          }) as Message,
      ),
    ),
  );
}
