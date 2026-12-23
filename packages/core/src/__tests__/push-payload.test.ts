import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type KithwirePush, parseKithwirePush } from "../push/push-payload";

const { pushes } = JSON.parse(
  readFileSync(
    new URL("../../conformance/fixtures.json", import.meta.url),
    "utf8",
  ),
) as {
  pushes: Array<{
    name: string;
    kithwire: string;
    expected: KithwirePush | null;
  }>;
};

describe("a received push", () => {
  it.each(pushes)("is read as every SDK reads it: $name", (vector) => {
    expect(parseKithwirePush({ kithwire: vector.kithwire }) ?? null).toEqual(
      vector.expected,
    );
  });

  it("says whom it is for and which Message it is about", () => {
    expect(parseKithwirePush({ kithwire: pushes[0]!.kithwire })).toEqual({
      type: "message.new",
      applicationId: "app",
      userId: "alice",
      channelId: "aaaaaaaa-0000-4000-8000-000000000001",
      messageId: 42,
      senderId: "bob",
      title: "Bob",
      body: 'He said "hi" 👋',
    });
  });

  it.each([undefined, null, {}, { kithwire: 7 }, { other: "{}" }])(
    "from elsewhere is not Kithwire's: %j",
    (data) => {
      expect(parseKithwirePush(data)).toBeUndefined();
    },
  );
});
