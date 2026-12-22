import { describe, it, expect } from "vitest";
import { nextMessageState } from "../client/message-state";

describe("Message State Machine", () => {
  it("transitions pending → sent on ack", () => {
    expect(nextMessageState("pending", "ack")).toBe("sent");
  });

  it("transitions pending → failed on timeout", () => {
    expect(nextMessageState("pending", "timeout")).toBe("failed");
  });

  it("transitions failed → pending on retry", () => {
    expect(nextMessageState("failed", "retry")).toBe("pending");
  });

  it("stays in sent for any event", () => {
    expect(nextMessageState("sent", "ack")).toBe("sent");
    expect(nextMessageState("sent", "timeout")).toBe("sent");
    expect(nextMessageState("sent", "retry")).toBe("sent");
  });

  it("ignores invalid transitions", () => {
    expect(nextMessageState("pending", "retry")).toBe("pending");
    expect(nextMessageState("failed", "ack")).toBe("failed");
  });
});
