import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nextConnectionState } from "../client/connection-state";
import { nextMessageState } from "../client/message-state";
import { normalizeMessage } from "../client/normalize";
import { messageSendProblem } from "../protocol/message-send-limits";
import type { Message } from "../types/message";
import { calcMessageGrouping } from "../utils/message-grouping";
import { getMessageType } from "../utils/message-type";

const fixtures = JSON.parse(
  readFileSync(
    new URL("../../conformance/fixtures.json", import.meta.url),
    "utf8",
  ),
);

describe("shared native conformance", () => {
  it("runs connection transitions", () => {
    for (const v of fixtures.connection)
      expect(nextConnectionState(v.state, v.event)).toBe(v.expected);
  });
  it("counts message content in UTF-16 units, as the gateway does", () => {
    for (const v of fixtures.messageContent.cases) {
      const frame = {
        type: "message.send",
        ref: "ref",
        channel_id: "aaaaaaaa-0000-4000-8000-000000000001",
        client_msg_id: "cccccccc-0000-4000-8000-000000000001",
        msg_type: "text",
        content: v.content,
      };
      expect([v.name, messageSendProblem(frame) === undefined]).toEqual([
        v.name,
        v.accepted,
      ]);
    }
  });
  it("refuses the message.send bodies the gateway refuses", () => {
    for (const v of fixtures.messageSendBodies.cases)
      expect([
        v.name,
        messageSendProblem(JSON.parse(v.json)) === undefined,
      ]).toEqual([v.name, v.accepted]);
  });
  it("runs sending transitions", () => {
    for (const v of fixtures.sending)
      expect(nextMessageState(v.state, v.event)).toBe(v.expected);
  });
  it("normalizes wire messages", () => {
    for (const v of fixtures.normalization)
      expect(normalizeMessage(v.raw)).toEqual(v.expected);
  });
  it("resolves message types", () => {
    for (const v of fixtures.types as Array<{
      message: Message;
      expected: string;
    }>)
      expect(getMessageType(v.message)).toBe(v.expected);
  });
  it("groups neighbouring messages", () => {
    for (const v of fixtures.grouping as Array<{
      previous: Message;
      current: Message;
      expected: unknown;
    }>)
      expect(
        calcMessageGrouping(true, v.current, v.previous, undefined),
      ).toEqual(v.expected);
  });
});
