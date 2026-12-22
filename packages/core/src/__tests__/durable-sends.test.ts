import { describe, expect, it } from "vitest";
import { AuthError } from "../client/auth-error";
import { ProtocolError } from "../client/errors";
import { clearStoredSends } from "../storage/kithwire-keys";
import {
  ack,
  channelId,
  connectAs,
  launch,
  queueOffline,
  refuse,
  relaunch,
  SEND_MS,
  send,
  sendAfterReconnect,
  sent,
} from "./support/client-run";
import { memoryStorage } from "./support/memory-storage";

describe("a send whose acknowledgement the process did not live to see", () => {
  it("is sent again after a restart when it had been queued offline", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    const written = sendAfterReconnect(first, "queued, then written");

    const second = await relaunch(storage);
    expect(second.transport.sent("message.send")).toEqual([written]);
  });

  it("is sent again after a restart when it was written while connected", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    const written = send(first, "written while connected");

    const second = await relaunch(storage);
    expect(second.transport.sent("message.send")).toEqual([written]);
  });

  it("keeps the order the sends were made in, queued or not", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    sendAfterReconnect(first, "one");
    send(first, "two");
    first.transport.frames = [];
    first.transport.change("reconnecting");
    first.transport.change("connected");
    expect(sent(first)).toEqual(["one", "two"]);

    expect(sent(await relaunch(storage))).toEqual(["one", "two"]);
  });

  it("is not sent again once the gateway acknowledged it", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    ack(first, sendAfterReconnect(first, "acknowledged"));

    expect(sent(await relaunch(storage))).toEqual([]);
  });

  it("is not sent again once it failed for its caller", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    refuse(first, send(first, "refused"), 4003);
    send(first, "timed out");
    first.timers.advance(SEND_MS);

    expect(sent(await relaunch(storage))).toEqual([]);
  });

  it("is settled by the answer to its replay: an acknowledgement or a duplicate", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    send(first, "lost with the process");
    send(first, "stored before the process died");

    const second = await relaunch(storage);
    const [lost, stored] = second.transport.sent("message.send");
    ack(second, lost!);
    refuse(second, stored!, 4090);
    expect(second.reported).toEqual([]);

    expect(sent(await relaunch(storage))).toEqual([]);
  });

  it("is dropped and reported when its replay is refused for good", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    send(first, "no longer a member");

    const second = await relaunch(storage);
    refuse(second, second.transport.sent("message.send")[0]!, 4003);
    expect(second.reported).toEqual([expect.any(ProtocolError)]);
    expect(second.reported).toMatchObject([{ code: 4003 }]);

    expect(sent(await relaunch(storage))).toEqual([]);
  });

  it.each([4029, 5000] as const)(
    "stays queued for the next connection when its replay answers %i",
    async (code) => {
      const { storage } = memoryStorage();
      const first = launch(storage);
      await connectAs(first, "alice");
      send(first, "try me later");

      const second = await relaunch(storage);
      refuse(second, second.transport.sent("message.send")[0]!, code);
      second.transport.frames = [];
      second.transport.change("reconnecting");
      second.transport.change("connected");
      expect(sent(second)).toEqual(["try me later"]);
    },
  );

  it("is not sent once it is older than the stale threshold", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage, "http://gw", {
      cache: { staleThresholdMs: 60_000 },
    });
    await connectAs(first, "alice");
    send(first, "yesterday's note");

    const second = launch(storage);
    second.clock.now += 60_001;
    await connectAs(second, "alice");
    expect(sent(second)).toEqual([]);
    expect(sent(await relaunch(storage))).toEqual([]);
  });
});

describe("a stored send and authentication", () => {
  const refusing = async () => new Response("{}", { status: 401 });

  it("survives a token refresh that could not reach the provider", async () => {
    const { storage } = memoryStorage();
    const offline = new TypeError("Provider offline");
    let calls = 0;
    // Connect (the REST request shares its token), then the refresh.
    const provider = () =>
      ++calls === 2 ? Promise.reject(offline) : Promise.resolve("token");
    const first = launch(
      storage,
      "http://gw",
      {},
      { fetch: refusing, provider },
    );
    await connectAs(first, "alice");
    queueOffline(first, "written before the outage");
    await expect(first.client.getChannel(channelId)).rejects.toBe(offline);

    expect(sent(await relaunch(storage))).toEqual([
      "written before the outage",
    ]);
  });

  it("is dropped with the session the gateway refuses for good", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage, "http://gw", {}, { fetch: refusing });
    await connectAs(first, "alice");
    queueOffline(first, "never to be sent");
    await first.client.getChannel(channelId).catch(() => {});
    expect(first.client.connectionState).toBe("unauthorized");

    expect(sent(await relaunch(storage))).toEqual([]);
  });

  // Only the client that made a send gives it up: the earlier run may be a
  // tab that is still signed in. `clearStoredSends` is the host's logout.
  it("left by an earlier run waits for the user's next sign-in when the provider denies this one", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    queueOffline(first, "sent after the next sign-in");

    const denied = launch(
      storage,
      "http://gw",
      {},
      {
        provider: () => Promise.reject(new AuthError()),
      },
    );
    await expect(denied.client.connect("alice")).rejects.toBeInstanceOf(
      AuthError,
    );
    expect(sent(denied)).toEqual([]);

    expect(sent(await relaunch(storage))).toEqual([
      "sent after the next sign-in",
    ]);
  });

  it("is removed for every client by the host's logout", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage);
    await connectAs(first, "alice");
    queueOffline(first, "never to be sent");
    const bob = launch(storage);
    await connectAs(bob, "bob");
    queueOffline(bob, "bob's");

    clearStoredSends(storage, { gatewayUrl: "http://gw", userId: "alice" });
    expect(sent(await relaunch(storage))).toEqual([]);
    expect(sent(await relaunch(storage, "bob"))).toEqual(["bob's"]);
  });
});

describe("clients sharing one storage", () => {
  it("keeps one user's unacknowledged send while another user connects and disconnects", async () => {
    const { storage } = memoryStorage();
    const alice = launch(storage);
    await connectAs(alice, "alice");
    queueOffline(alice, "alice's note");

    const bob = launch(storage);
    await connectAs(bob, "bob");
    send(bob, "bob's note");
    await bob.client.disconnect();
    expect(sent(bob)).toEqual(["bob's note"]);

    expect(sent(await relaunch(storage, "alice"))).toEqual(["alice's note"]);
  });

  it("never sends one gateway's queue to another gateway", async () => {
    const { storage } = memoryStorage();
    const first = launch(storage, "http://gw-one");
    await connectAs(first, "alice");
    queueOffline(first, "for gateway one");

    const other = launch(storage, "http://gw-two");
    await connectAs(other, "alice");
    expect(sent(other)).toEqual([]);

    const again = launch(storage, "http://gw-one/");
    await connectAs(again, "alice");
    expect(sent(again)).toEqual(["for gateway one"]);
  });

  it("keeps two Applications' queues apart for one user id on one gateway", async () => {
    const { storage } = memoryStorage();
    const shop = launch(storage, "http://gw", { applicationId: "shop" });
    await connectAs(shop, "alice");
    queueOffline(shop, "for the shop");

    const support = launch(storage, "http://gw", { applicationId: "support" });
    await connectAs(support, "alice");
    expect(sent(support)).toEqual([]);
    await support.client.disconnect();

    const again = launch(storage, "http://gw", { applicationId: "shop" });
    await connectAs(again, "alice");
    expect(sent(again)).toEqual(["for the shop"]);
  });

  it("keeps a user's unacknowledged send when another client is refused its session", async () => {
    const { storage } = memoryStorage();
    const alice = launch(storage);
    await connectAs(alice, "alice");
    queueOffline(alice, "alice's note");

    const bob = launch(storage);
    await connectAs(bob, "bob");
    bob.transport.change("unauthorized");

    expect(sent(await relaunch(storage, "alice"))).toEqual(["alice's note"]);
  });

  it("keeps both tabs' sends when one user is signed in twice", async () => {
    const { storage } = memoryStorage();
    const one = launch(storage);
    const two = launch(storage);
    await connectAs(one, "alice");
    await connectAs(two, "alice");
    queueOffline(one, "from tab one");
    ack(two, sendAfterReconnect(two, "from tab two"));

    expect(sent(await relaunch(storage))).toEqual(["from tab one"]);
  });
});
