import type { PushPlatform } from "../db/push-devices";

// What a device is sent about one Message, and the Firebase message that
// carries it (docs/push-notifications.md).

// Firebase refuses a message over 4,096 bytes; these keep the largest one,
// its text in both places it is sent, well under that.
export const TITLE_MAX = 80;
export const BODY_MAX = 200;
// How much of a Message is read for its notification.
const SOURCE_MAX = 2000;

const NEW_MESSAGE = "New message";

export interface PushSubject {
  readonly applicationId: string;
  // Who the push is for: an app signed in as someone else discards it.
  readonly userId: string;
  readonly channelId: string;
  readonly messageId: number;
  readonly senderId: string;
  readonly senderName: string | null;
  // The sender is an Agent participant, whose text is Markdown.
  readonly senderIsAgent: boolean;
  readonly channelMetadata: Readonly<Record<string, unknown>> | null;
  readonly type: string;
  readonly content: string | null;
  readonly fileName: string | null;
}

const usable = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

// One line of at most `max` characters, never cut inside one.
const clip = (text: string, max: number): string => {
  const line = [...text.replace(/[\s\p{Cc}]+/gu, " ").trim()];
  return line.length <= max
    ? line.join("")
    : `${line
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
};

// An Agent's Markdown as a lock screen can show it: the words without the
// marks. Only what the kits render (CommonMark's common part) is unwrapped;
// anything else stays as it was written.
export const plainText = (markdown: string): string =>
  markdown
    .replace(/^[ \t]*(```|~~~).*$/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|>)[ \t]+/gm, "")
    .replace(/^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/gm, "")
    .replace(/(\*\*|__)(?=\S)([^\n]*?\S)\1/g, "$2")
    .replace(/(?<![\w*])\*(?=\S)([^*\n]*\S)\*(?![\w*])/g, "$1")
    .replace(/(?<![\w_])_(?=\S)([^_\n]*\S)_(?![\w_])/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1");

const describe = (subject: PushSubject): string => {
  const content = [...(subject.content ?? "")].slice(0, SOURCE_MAX).join("");
  const written = usable(subject.senderIsAgent ? plainText(content) : content);
  if (written !== undefined) return written;
  if (subject.type === "file") return subject.fileName ?? "Sent a file";
  if (subject.type === "custom") return "Sent a card";
  return NEW_MESSAGE;
};

export interface PushText {
  readonly title: string;
  readonly body: string;
}

// The title is the Channel's name, or the sender's when the Channel has none;
// in a named Channel the sender leads the body. Without content nothing of
// the Message or of anyone's name is said.
export const pushText = (
  subject: PushSubject,
  includeContent: boolean,
): PushText => {
  if (!includeContent) return { title: NEW_MESSAGE, body: "" };
  const channel =
    usable(subject.channelMetadata?.["name"]) ??
    usable(subject.channelMetadata?.["title"]);
  const sender = usable(subject.senderName);
  const said = describe(subject);
  return {
    title: clip(channel ?? sender ?? NEW_MESSAGE, TITLE_MAX),
    body: clip(
      channel !== undefined && sender !== undefined
        ? `${sender}: ${said}`
        : said,
      BODY_MAX,
    ),
  };
};

export interface FcmMessage {
  readonly token: string;
  readonly data: Readonly<Record<string, string>>;
  readonly notification?: Partial<PushText>;
  readonly android?: Readonly<Record<string, unknown>>;
  readonly apns?: Readonly<Record<string, unknown>>;
}

// The `kithwire` data key every push carries: one JSON object, snake_case.
// SDKs read it back (`KithwirePush`), and the app opens the Channel it names.
const payload = (subject: PushSubject, { title, body }: PushText) =>
  JSON.stringify({
    type: "message.new",
    application_id: subject.applicationId,
    user_id: subject.userId,
    channel_id: subject.channelId,
    message_id: subject.messageId,
    sender_id: subject.senderId,
    title,
    body,
  });

// Android gets data only, at high priority: the app is always the one to show
// the notification, so it can route the tap, use its own channel and icon, and
// stay quiet when the Channel is on screen. iOS and the web show an alert
// themselves. An iOS alert may be changed by a notification service extension
// (`mutable-content`), and a Channel's alerts are grouped.
const carried = (
  token: string,
  platform: PushPlatform,
  kithwire: string,
  text: PushText,
  threadId: string | undefined,
): FcmMessage => {
  const data = { kithwire };
  const notification = {
    title: text.title,
    ...(text.body === "" ? {} : { body: text.body }),
  };
  switch (platform) {
    case "android":
      return { token, data, android: { priority: "HIGH" } };
    case "ios":
      return {
        token,
        data,
        notification,
        apns: {
          headers: { "apns-priority": "10" },
          payload: {
            aps: {
              sound: "default",
              "mutable-content": 1,
              ...(threadId === undefined ? {} : { "thread-id": threadId }),
            },
          },
        },
      };
    case "web":
      return { token, data, notification };
  }
};

export const fcmMessage = (
  token: string,
  platform: PushPlatform,
  subject: PushSubject,
  text: PushText,
): FcmMessage =>
  carried(token, platform, payload(subject, text), text, subject.channelId);

const TEST_TEXT: PushText = {
  title: "Test notification",
  body: "Push notifications work on this device.",
};

// What an Operator's test sends: a push that names no Channel.
export const testMessage = (
  token: string,
  platform: PushPlatform,
  to: { readonly applicationId: string; readonly userId: string },
): FcmMessage =>
  carried(
    token,
    platform,
    JSON.stringify({
      type: "test",
      application_id: to.applicationId,
      user_id: to.userId,
      ...TEST_TEXT,
    }),
    TEST_TEXT,
    undefined,
  );
