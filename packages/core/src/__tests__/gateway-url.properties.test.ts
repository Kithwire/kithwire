import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createKithwireClient } from "../client/create-kithwire-client";
import { canonicalGatewayUrl, gatewayRoot } from "../client/gateway-url";
import { MemoryCacheAdapter } from "../storage/memory-cache-adapter";
import { clearStoredSends, storageScope } from "../storage/kithwire-keys";
import { flush, fuzzParameters, fuzzTimeout, StubTransport } from "../testing";

/** `gatewayRoot`'s answer, or the message it refused with. */
function outcome(url: string): { root: string } | { refused: string } {
  try {
    return { root: gatewayRoot(url) };
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError);
    return { refused: (error as Error).message };
  }
}

const label = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}[a-z0-9]$/);
const hostName = fc
  .array(label, { minLength: 1, maxLength: 3 })
  .map((labels) => labels.join("."));
const validPort = fc.integer({ min: 1, max: 65_535 });
/** Mixed case, as a person may type it. */
const cased = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) =>
      [...text]
        .map((char, i) => (upper[i] ? char.toUpperCase() : char))
        .join(""),
    );

/** A spelling of a valid gateway root, with the root a URL parser reads. */
const validSpelling = fc
  .record({
    scheme: fc.constantFrom("http", "https"),
    host: hostName,
    port: fc.option(validPort, { nil: undefined }),
    slashes: fc.constantFrom("", "/", "//"),
    padding: fc.constantFrom("", " ", "\n"),
  })
  .chain(({ scheme, host, port, slashes, padding }) =>
    fc
      .tuple(cased(scheme), cased(host))
      .map(([spelledScheme, spelledHost]) => ({
        url: `${padding}${spelledScheme}://${spelledHost}${port === undefined ? "" : `:${port}`}${slashes}${padding}`,
        origin: new URL(
          `${scheme}://${host}${port === undefined ? "" : `:${port}`}`,
        ).origin,
      })),
  );

/** Near-URLs: every part may be valid or broken in a way a host may write. */
const nearUrl = fc
  .record({
    scheme: fc.constantFrom("http", "https", "HTTPS", "ws", "wss", "ftp", ""),
    userinfo: fc.constantFrom("", "user@", "user:pw@"),
    host: fc.oneof(
      hostName,
      fc.constantFrom(
        "",
        "chat example.com",
        "[::1]",
        "[::1",
        "::1]",
        "[fe80::1]",
        "1.2",
        "010.0.0.1",
        "127.0.0.1",
        "256.1.1.1",
        "host.0x10",
        "-bad-",
        "a..b",
        "exa%6dple.com",
        "bücher.example",
      ),
    ),
    port: fc.constantFrom(
      "",
      ":3100",
      ":443",
      ":80",
      ":0",
      ":65535",
      ":65536",
      ":abc",
      ":",
      ":12 ",
    ),
    path: fc.constantFrom("", "/", "//", "/chat/v1", "/ws", "/a@b"),
    query: fc.constantFrom("", "?", "?token=abc"),
    fragment: fc.constantFrom("", "#", "#top"),
  })
  .map(
    (p) =>
      `${p.scheme}${p.scheme === "" ? "" : "://"}${p.userinfo}${p.host}${p.port}${p.path}${p.query}${p.fragment}`,
  );

describe("gatewayRoot properties", () => {
  it(
    "reads every spelling of a root as the origin a URL parser reads",
    () => {
      fc.assert(
        fc.property(validSpelling, ({ url, origin }) => {
          expect(gatewayRoot(url)).toBe(origin);
        }),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it(
    "accepts only what is already an origin, and its answer is canonical",
    () => {
      fc.assert(
        fc.property(fc.oneof(nearUrl, fc.string()), (url) => {
          const result = outcome(url);
          if ("refused" in result) return;
          const parsed = new URL(result.root);
          expect(parsed.origin).toBe(result.root);
          expect(parsed.username + parsed.password).toBe("");
          expect(parsed.pathname + parsed.search + parsed.hash).toBe("/");
          expect(gatewayRoot(result.root)).toBe(result.root);
        }),
        fuzzParameters(2000),
      );
    },
    fuzzTimeout(),
  );

  it(
    "never repeats credentials, a query or a fragment in its refusal",
    () => {
      const secret = fc.stringMatching(/^zq[0-9a-f]{12}$/);
      fc.assert(
        fc.property(
          secret,
          hostName,
          fc.constantFrom(
            "userinfo",
            "password-with-slash",
            "query",
            "fragment",
          ),
          fc.constantFrom("", "/chat/v1", ":99999"),
          (token, host, where, extra) => {
            const url = {
              userinfo: `https://user:${token}@${host}${extra}`,
              "password-with-slash": `https://user:pa/${token}@${host}${extra}`,
              query: `https://${host}${extra}?token=${token}`,
              fragment: `https://${host}${extra}#${token}`,
            }[where];
            const result = outcome(url);
            expect(result).toHaveProperty("refused");
            expect(JSON.stringify(result)).not.toContain(token);
          },
        ),
        fuzzParameters(500),
      );
    },
    fuzzTimeout(),
  );

  it(
    "names one storage scope for every spelling of a gateway",
    () => {
      fc.assert(
        fc.property(validSpelling, ({ url, origin }) => {
          expect(storageScope({ gatewayUrl: url, userId: "u1" })).toBe(
            storageScope({ gatewayUrl: origin, userId: "u1" }),
          );
        }),
        fuzzParameters(300),
      );
    },
    fuzzTimeout(),
  );
});

describe("gatewayRoot regressions", () => {
  it.each([
    ["http://localhost:abc", "has a port that is not a number"],
    ["http://localhost:65536", "has a port that is not a number"],
    ["http://localhost:0", "has a port that is not a number"],
    ["http://chat example.com", "has a host that is not a valid name"],
    ["http://[::1", "has a host that is not a valid name"],
    ["http://::1]", "has a host that is not a valid name"],
    ["http://010.0.0.1", "has a host that is not a valid name"],
  ])("refuses %j", (url, reason) => {
    expect(() => gatewayRoot(url)).toThrow(reason);
  });

  it.each([
    ["HTTPS://Chat.Example.test:443/", "https://chat.example.test"],
    ["http://LOCALHOST:80", "http://localhost"],
    ["http://localhost:03100", "http://localhost:3100"],
    ["http://[FE80::1]:3100/", "http://[fe80::1]:3100"],
    ["http://kithwire_gateway:3100", "http://kithwire_gateway:3100"],
    ["http://127.0.0.1:55962", "http://127.0.0.1:55962"],
  ])("spells %j as %j", (url, root) => {
    expect(gatewayRoot(url)).toBe(root);
  });

  it("says where the mistake is without repeating a password or a token", () => {
    const withPassword = outcome("https://user:hunter2@chat.example.com");
    expect(withPassword).toEqual({
      refused: expect.stringContaining("must not carry credentials"),
    });
    expect(JSON.stringify(withPassword)).not.toMatch(/hunter2|user/);
    const withToken = outcome("https://chat.example.com/chat/v1?token=abc123");
    expect(withToken).toEqual({
      refused: expect.stringContaining(
        'Kithwire gateway URL "https://chat.example.com/chat/v1" has the path "/chat/v1"',
      ),
    });
    expect(JSON.stringify(withToken)).not.toContain("abc123");
  });

  it("keeps a URL a direct ChatClientImpl holds, less its trailing slash", () => {
    expect(canonicalGatewayUrl("https://gw.example/chat/v1/")).toBe(
      "https://gw.example/chat/v1",
    );
  });
});

describe("clearStoredSends and the client agree on the gateway's name", () => {
  it("removes a send stored by a client created with another spelling", async () => {
    const storage = new MemoryCacheAdapter();
    const client = createKithwireClient({
      url: "HTTPS://chat.example.test/",
      getToken: () => "token",
      transport: new StubTransport(true),
      storage,
    });
    void client.connect("u1").catch(() => {});
    await flush();
    client
      .sendMessage("aaaaaaaa-0000-4000-8000-000000000001", {
        content: "hello",
        clientMsgId: "cccccccc-0000-4000-8000-000000000001",
      })
      .promise.catch(() => {});
    await flush();
    const stored = () =>
      storage
        .getAllKeys()
        .filter((key) => key.includes("cccccccc-0000-4000-8000-000000000001"))
        .length;
    expect(stored()).toBe(1);

    clearStoredSends(storage, {
      gatewayUrl: "HTTPS://chat.example.test/",
      userId: "u1",
    });
    expect(stored()).toBe(0);
    client.disconnect();
  });
});

describe("IPv6 gateway hosts", () => {
  it("refuses a literal with two compressed runs", () => {
    expect(outcome("http://[1::2::3]")).toHaveProperty("refused");
    expect(outcome("http://[1:2:3:4:5:6:7:8:9]")).toHaveProperty("refused");
    expect(outcome("http://[12345::1]")).toHaveProperty("refused");
    expect(outcome("http://[::1.2.3]")).toHaveProperty("refused");
  });

  it("names loopback the same however it is spelt, and so stores under one scope", () => {
    const spellings = [
      "http://[::1]:8080",
      "http://[0:0:0:0:0:0:0:1]:8080",
      "http://[0000::0001]:8080/",
      "HTTP://[::0:1]:8080",
    ];
    expect(new Set(spellings.map(gatewayRoot))).toEqual(
      new Set(["http://[::1]:8080"]),
    );
    const scopes = spellings.map((gatewayUrl) =>
      storageScope({ gatewayUrl, applicationId: "app", userId: "alice" }),
    );
    expect(new Set(scopes).size).toBe(1);
  });

  it("canonicalizes every IPv6 literal as a WHATWG URL parser does", () => {
    fc.assert(
      fc.property(fc.ipV6(), validPort, (address, port) => {
        const url = `https://[${address}]:${port}`;
        expect(gatewayRoot(url)).toBe(new URL(url).origin);
      }),
      fuzzParameters(200),
    );
  });
});

describe("clearStoredSends and keys written before canonical scopes", () => {
  it("removes the identity's queue entries stored under another spelling of its gateway, and nobody else's", () => {
    const storage = new MemoryCacheAdapter();
    const keyFor = (gateway: string, app: string | null, user: string) =>
      `kithwire_queue_${JSON.stringify([gateway, app, user])}:entry`;
    const mine = [
      keyFor("HTTPS://Chat.Example:443", "app", "alice"),
      keyFor("https://chat.example", "app", "alice"),
    ];
    const odd = keyFor("https://chat.example", "app", 'a"]:b');
    const others = [
      keyFor("https://chat.example", "app", "Alice"),
      keyFor("https://chat.example", "App", "alice"),
      keyFor("https://chat.example", null, "alice"),
      keyFor("https://chat.example:8443", "app", "alice"),
    ];
    for (const key of [...mine, ...others, odd]) storage.setItem(key, "{}");
    clearStoredSends(storage, {
      gatewayUrl: "HTTPS://Chat.Example:443",
      applicationId: "app",
      userId: "alice",
    });
    expect(storage.getAllKeys().sort()).toEqual([...others, odd].sort());
    clearStoredSends(storage, {
      gatewayUrl: "https://chat.example",
      applicationId: "app",
      userId: 'a"]:b',
    });
    expect(storage.getAllKeys().sort()).toEqual([...others].sort());
  });
});
