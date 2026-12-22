import { describe, expect, it } from "vitest";
import { messageSendProblem } from "../protocol/message-send-limits";

const send = {
  type: "message.send",
  ref: "ref-1",
  channel_id: "11111111-1111-4111-8111-111111111111",
  client_msg_id: "22222222-2222-4222-8222-222222222222",
  msg_type: "text",
  content: "hello",
};
const emoji = "\u{1F600}";

describe("messageSendProblem holds a send to the gateway's message.send rules", () => {
  it.each([
    ["a text message", {}],
    ["a custom message without content", { msg_type: "custom", content: "" }],
    [
      "a custom type of 64 characters",
      { msg_type: "custom", custom_type: "a".repeat(64) },
    ],
    [
      "a custom type of 64 astral characters",
      { msg_type: "custom", custom_type: emoji.repeat(64) },
    ],
    ["a ref of 128 astral characters", { ref: emoji.repeat(128) }],
    ["a parent id as a number", { parent_id: 12 }],
    ["a parent id as a decimal string", { parent_id: "12" }],
    ["an empty attachments list", { attachments: [] }],
    [
      "an upper-case UUID",
      { channel_id: "AAAAAAAA-1111-4111-8111-111111111111" },
    ],
  ])("accepts %s", (_, change) => {
    expect(messageSendProblem({ ...send, ...change })).toBeUndefined();
  });

  it.each([
    ["empty text", { content: "" }],
    ["a file message", { msg_type: "file" }],
    [
      "an attachment",
      {
        attachments: [
          { storage_key: "k", file_name: "f", mime_type: "m", file_size: 1 },
        ],
      },
    ],
    [
      "a custom type of 65 characters",
      { msg_type: "custom", custom_type: "a".repeat(65) },
    ],
    [
      "a custom type of 65 astral characters",
      { msg_type: "custom", custom_type: emoji.repeat(65) },
    ],
    ["an empty custom type", { msg_type: "custom", custom_type: "" }],
    ["a ref of 129 characters", { ref: "r".repeat(129) }],
    ["an empty ref", { ref: "" }],
    ["a field the gateway does not know", { sender_id: "alice" }],
    ["a channel id that is not a UUID", { channel_id: "channel-1" }],
    ["a client_msg_id that is not a UUID", { client_msg_id: "c-1" }],
    ["a parent id of 0", { parent_id: 0 }],
    ["a fractional parent id", { parent_id: 1.5 }],
    ["a parent id string with a leading zero", { parent_id: "012" }],
    ["a NUL in content", { content: "a\u0000b" }],
    ["a lone surrogate in content", { content: "a\ud800b" }],
    ["a NUL in a metadata key", { metadata: { "a\u0000": 1 } }],
    ["metadata holding a BigInt", { metadata: { duration: 3n } }],
  ])("refuses %s", (_, change) => {
    expect(messageSendProblem({ ...send, ...change })).toEqual(
      expect.any(String),
    );
  });

  it("accepts a text send without msg_type, which the gateway reads as text", () => {
    const { msg_type: _, ...untyped } = send;
    expect(messageSendProblem(untyped)).toBeUndefined();
    expect(messageSendProblem({ ...untyped, content: "" })).toEqual(
      expect.any(String),
    );
  });

  it("refuses a null msg_type, which the gateway does not read as text", () => {
    expect(messageSendProblem({ ...send, msg_type: null })).toEqual(
      expect.any(String),
    );
  });

  it("accepts a custom send without content", () => {
    const { content: _, ...empty } = send;
    expect(
      messageSendProblem({ ...empty, msg_type: "custom" }),
    ).toBeUndefined();
  });

  it("refuses a UUID followed by a line ending", () => {
    expect(
      messageSendProblem({ ...send, client_msg_id: `${send.client_msg_id}\n` }),
    ).toEqual(expect.any(String));
  });

  it("judges the frame as JSON carries it", () => {
    // JSON leaves out a key whose value is undefined, and sends what toJSON answers.
    expect(
      messageSendProblem({ ...send, metadata: { _actions: undefined, a: 1 } }),
    ).toBeUndefined();
    expect(
      messageSendProblem({ ...send, metadata: { toJSON: () => [1] } }),
    ).toEqual(expect.any(String));
    expect(
      messageSendProblem(
        JSON.parse(
          '{"type":"message.send","ref":"r","channel_id":"11111111-1111-4111-8111-111111111111","client_msg_id":"22222222-2222-4222-8222-222222222222","content":"hi","parent_id":12.0}',
        ),
      ),
    ).toBeUndefined();
  });
});
