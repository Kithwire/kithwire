import { randomBytes } from "node:crypto";
import { fuzzParameters } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compileSigningKeys } from "../src/auth/keys";
import {
  openPushCredential,
  parseServiceAccount,
  sealPushCredential,
} from "../src/push/credentials";
import {
  BODY_MAX,
  fcmMessage,
  type PushSubject,
  pushText,
  testMessage,
  TITLE_MAX,
} from "../src/push/notification";
import { PUSH_MAX_ATTEMPTS, pushRetryDelayMs } from "../src/push/delivery";
import {
  generateWebhookSecret,
  openWebhookSecret,
  sealWebhookSecret,
} from "../src/webhooks/secrets";
import { serviceAccount } from "./helpers/fake-firebase";

const subject = (changes: Partial<PushSubject> = {}): PushSubject => ({
  applicationId: "alpha",
  userId: "reader",
  channelId: "0b0f6a0e-6f0e-4d53-8e8e-0c3f5b1a2d4c",
  messageId: 7,
  senderId: "sender",
  senderName: "Asha",
  senderIsAgent: false,
  channelMetadata: null,
  type: "text",
  content: "Hello there",
  fileName: null,
  ...changes,
});

describe("the notification's text", () => {
  it("says nothing of the Message, its sender or its Channel unless content is included", () => {
    const text = pushText(
      subject({ channelMetadata: { name: "Oncology" } }),
      false,
    );
    expect(text).toEqual({ title: "New message", body: "" });
  });

  it.each([
    ["a direct Message", {}, "Asha", "Hello there"],
    [
      "a named Channel",
      { channelMetadata: { name: "Team" } },
      "Team",
      "Asha: Hello there",
    ],
    [
      "a titled Channel",
      { channelMetadata: { title: "Team" } },
      "Team",
      "Asha: Hello there",
    ],
    [
      "names that are not text",
      { channelMetadata: { name: 7 }, senderName: " " },
      "New message",
      "Hello there",
    ],
    [
      "a file",
      { type: "file", content: null, fileName: "scan.pdf" },
      "Asha",
      "scan.pdf",
    ],
    ["a card", { type: "custom", content: null }, "Asha", "Sent a card"],
    ["an empty Message", { content: "" }, "Asha", "New message"],
    [
      "several lines",
      { content: "One\n\n two\tthree" },
      "Asha",
      "One two three",
    ],
    [
      "Markdown a person typed",
      { content: "2 * 3 * 4 is **not** bold" },
      "Asha",
      "2 * 3 * 4 is **not** bold",
    ],
    [
      "an Agent's Markdown",
      {
        senderIsAgent: true,
        content:
          "## Next steps\n\n1. **Rest** for a day\n- See [a guide](https://example.test/a)\n\n```\ncode\n```",
      },
      "Asha",
      "Next steps Rest for a day See a guide code",
    ],
  ] as const)("describes %s", (_, changes, title, body) => {
    expect(pushText(subject(changes), true)).toEqual({ title, body });
  });

  it("stays inside its limits and never splits a character, whatever is written", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: "grapheme", maxLength: 600 }),
        fc.string({ unit: "grapheme", maxLength: 200 }),
        fc.boolean(),
        (content, name, senderIsAgent) => {
          const { title, body } = pushText(
            subject({ content, channelMetadata: { name }, senderIsAgent }),
            true,
          );
          expect([...title].length).toBeLessThanOrEqual(TITLE_MAX);
          expect([...body].length).toBeLessThanOrEqual(BODY_MAX);
          expect(title).not.toBe("");
          expect(title + body).not.toMatch(/\p{Surrogate}/u);
          expect(title + body).not.toMatch(/\p{Cc}/u);
        },
      ),
      fuzzParameters(),
    );
  });

  it("is quick on text made to upset a pattern", () => {
    for (const piece of ["*", "_", "[", "**a", "](", "`", "- ", "> ", "\n"]) {
      const started = performance.now();
      pushText(
        subject({ content: piece.repeat(20_000), senderIsAgent: true }),
        true,
      );
      expect(performance.now() - started, piece).toBeLessThan(1000);
    }
  });
});

describe("the Firebase message", () => {
  const text = { title: "Asha", body: "Hello" };

  it("carries one data key that names the recipient, the Channel and the Message", () => {
    for (const platform of ["android", "ios", "web"] as const) {
      const message = fcmMessage("token", platform, subject(), text);
      expect(Object.keys(message.data)).toEqual(["kithwire"]);
      expect(JSON.parse(message.data["kithwire"]!)).toEqual({
        type: "message.new",
        application_id: "alpha",
        user_id: "reader",
        channel_id: "0b0f6a0e-6f0e-4d53-8e8e-0c3f5b1a2d4c",
        message_id: 7,
        sender_id: "sender",
        title: "Asha",
        body: "Hello",
      });
    }
  });

  it("leaves showing it to the app on Android, and to the system elsewhere", () => {
    const android = fcmMessage("token", "android", subject(), text);
    expect(android.notification).toBeUndefined();
    expect(android.android).toEqual({ priority: "HIGH" });
    const ios = fcmMessage("token", "ios", subject(), text);
    expect(ios.notification).toEqual(text);
    expect(ios.apns).toMatchObject({
      payload: {
        aps: {
          "mutable-content": 1,
          "thread-id": "0b0f6a0e-6f0e-4d53-8e8e-0c3f5b1a2d4c",
        },
      },
    });
    expect(fcmMessage("token", "web", subject(), text).notification).toEqual(
      text,
    );
  });

  it("stays under Firebase's 4,096 bytes at its largest", () => {
    const wide = "🧑‍🧑‍🧒".repeat(400);
    const largest = subject({
      applicationId: "a".repeat(64),
      userId: "u".repeat(128),
      senderId: "s".repeat(128),
      messageId: Number.MAX_SAFE_INTEGER,
      content: wide,
      channelMetadata: { name: wide },
    });
    const { token: _, ...message } = fcmMessage(
      "",
      "ios",
      largest,
      pushText(largest, true),
    );
    expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThan(4096);
  });

  it("names no Channel in a test", () => {
    const message = testMessage("token", "ios", {
      applicationId: "alpha",
      userId: "reader",
    });
    expect(JSON.parse(message.data["kithwire"]!)).toEqual({
      type: "test",
      application_id: "alpha",
      user_id: "reader",
      title: "Test notification",
      body: "Push notifications work on this device.",
    });
    expect(JSON.stringify(message.apns)).not.toContain("thread-id");
  });
});

describe("a service account", () => {
  const account = serviceAccount();

  it("is read from the file Firebase downloads", () => {
    expect(parseServiceAccount(account.json)).toEqual({
      projectId: "demo-project",
      clientEmail: account.file.client_email,
      privateKey: account.privateKey,
    });
  });

  it.each([
    ["not JSON", "{", "not valid JSON"],
    ["a list", "[]", '"type": "service_account"'],
    ["null", "null", "not a JSON object"],
    [
      "google-services.json",
      JSON.stringify({ project_info: {}, client: [] }),
      "not google-services.json",
    ],
    [
      "a project that would change the request's path",
      JSON.stringify({ ...account.file, project_id: "a/../../b" }),
      "project_id",
    ],
    [
      "no e-mail address",
      JSON.stringify({ ...account.file, client_email: "x" }),
      "client_email",
    ],
    [
      "a key that is not one",
      JSON.stringify({ ...account.file, private_key: "SECRET-TEXT" }),
      "private_key",
    ],
  ])("is refused when it is %s, without repeating it", (_, json, problem) => {
    const parsed = parseServiceAccount(json);
    expect(parsed).toHaveProperty("problem");
    const said = (parsed as { problem: string }).problem;
    expect(said).toContain(problem);
    expect(said).not.toContain("SECRET-TEXT");
  });

  it("opens again only for its Application, its purpose and its signing key", () => {
    const secrets = { a: randomBytes(32).toString("hex") };
    const keys = compileSigningKeys({ active: "a", keys: secrets });
    const sealed = sealPushCredential(keys, "alpha", account.privateKey);
    expect(sealed.sealed).not.toContain("PRIVATE KEY");
    expect(openPushCredential(keys, "alpha", sealed)).toBe(account.privateKey);
    expect(openPushCredential(keys, "beta", sealed)).toBeUndefined();
    const other = compileSigningKeys({
      active: "a",
      keys: { a: randomBytes(32).toString("hex") },
    });
    expect(openPushCredential(other, "alpha", sealed)).toBeUndefined();
    // Nor as a webhook secret, or the other way about.
    expect(openWebhookSecret(keys, "alpha", sealed)).toBeUndefined();
    expect(
      openPushCredential(
        keys,
        "alpha",
        sealWebhookSecret(keys, "alpha", generateWebhookSecret()),
      ),
    ).toBeUndefined();
  });
});

it("spreads its attempts over about five minutes", () => {
  const waits = Array.from({ length: PUSH_MAX_ATTEMPTS - 1 }, (_, n) =>
    pushRetryDelayMs(n + 1),
  );
  expect(waits).toEqual([10_000, 20_000, 40_000, 80_000, 160_000]);
});
