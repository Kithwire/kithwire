export type PushPlatform = "android" | "ios" | "web";

/** The data key of a push that holds Kithwire's payload. */
export const PUSH_DATA_KEY = "kithwire";

/** Where a user is reached: a Firebase registration token of the app. */
export interface PushDevice {
  token: string;
  platform: PushPlatform;
}

/**
 * What a push from Kithwire says (docs/push-notifications.md). Show `title`
 * and `body` as they are; without a `channelId` it is an Operator's test.
 */
export interface KithwirePush {
  /** `message.new`, `test`, or a type from a newer gateway. */
  type: string;
  applicationId: string;
  /** Who it is for. Show nothing while someone else is signed in. */
  userId: string;
  title: string;
  /** Empty when the Application's notifications carry no content. */
  body: string;
  channelId?: string;
  messageId?: number;
  senderId?: string;
}

const text = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : undefined;

/**
 * Reads the data of a received push; undefined when it is not Kithwire's, so
 * an app that gets pushes from elsewhere too can hand it all of them.
 */
export function parseKithwirePush(
  data: Readonly<Record<string, unknown>> | null | undefined,
): KithwirePush | undefined {
  const raw = data?.[PUSH_DATA_KEY];
  if (typeof raw !== "string") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const wire = parsed as Record<string, unknown>;
  const type = text(wire["type"]);
  const applicationId = text(wire["application_id"]);
  const userId = text(wire["user_id"]);
  const title = text(wire["title"]);
  if (!type || !applicationId || !userId || !title) return undefined;
  const channelId = text(wire["channel_id"]);
  const messageId = wire["message_id"];
  const senderId = text(wire["sender_id"]);
  return {
    type,
    applicationId,
    userId,
    title,
    body: text(wire["body"]) ?? "",
    ...(channelId === undefined ? {} : { channelId }),
    ...(typeof messageId === "number" &&
    Number.isSafeInteger(messageId) &&
    messageId > 0
      ? { messageId }
      : {}),
    ...(senderId === undefined ? {} : { senderId }),
  };
}
