import { describe, it, expect, vi } from "vitest";
import { createPubSub } from "../pubsub/index";

interface TestEvents {
  message: { text: string };
  count: number;
}

describe("PubSub", () => {
  it("delivers events to subscribers", () => {
    const pubsub = createPubSub<TestEvents>();
    const handler = vi.fn();

    pubsub.subscribe("message", handler);
    pubsub.publish("message", { text: "hello" });

    expect(handler).toHaveBeenCalledWith({ text: "hello" });
  });

  it("supports multiple subscribers", () => {
    const pubsub = createPubSub<TestEvents>();
    const h1 = vi.fn();
    const h2 = vi.fn();

    pubsub.subscribe("message", h1);
    pubsub.subscribe("message", h2);
    pubsub.publish("message", { text: "hello" });

    expect(h1).toHaveBeenCalledOnce();
    expect(h2).toHaveBeenCalledOnce();
  });

  it("unsubscribes correctly", () => {
    const pubsub = createPubSub<TestEvents>();
    const handler = vi.fn();

    const unsub = pubsub.subscribe("message", handler);
    unsub();
    pubsub.publish("message", { text: "hello" });

    expect(handler).not.toHaveBeenCalled();
  });

  it("handles different event types independently", () => {
    const pubsub = createPubSub<TestEvents>();
    const msgHandler = vi.fn();
    const countHandler = vi.fn();

    pubsub.subscribe("message", msgHandler);
    pubsub.subscribe("count", countHandler);
    pubsub.publish("count", 42);

    expect(msgHandler).not.toHaveBeenCalled();
    expect(countHandler).toHaveBeenCalledWith(42);
  });

  it("does not throw when publishing with no subscribers", () => {
    const pubsub = createPubSub<TestEvents>();
    expect(() => pubsub.publish("message", { text: "hello" })).not.toThrow();
  });
});
