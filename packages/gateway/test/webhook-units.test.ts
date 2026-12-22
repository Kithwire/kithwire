import { randomBytes, randomUUID } from "node:crypto";
import { fuzzParameters } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { compileSigningKeys } from "../src/auth/keys";
import {
  endpointConcurrency,
  RETRY_BASE_MS,
  RETRY_CAP_MS,
  retryDelayMs,
} from "../src/webhooks/delivery";
import {
  isPrivateAddress,
  isPublicAddress,
  mayReach,
  type NetworkAddress,
  parseDestination,
} from "../src/webhooks/destination";
import {
  encodeEvent,
  renderEventData,
  WEBHOOK_EVENT_TYPES,
} from "../src/webhooks/events";
import {
  generateWebhookSecret,
  openWebhookSecret,
  sealWebhookSecret,
} from "../src/webhooks/secrets";
import { signatureHeader } from "../src/webhooks/signature";
import { TEST_SIGNING_KEYS } from "./helpers/jwt";
import { verifiesSignature } from "./helpers/webhook-receiver";

describe("the signature", () => {
  it("is the documented HMAC: a vector computed with openssl", () => {
    // printf '%s' '1700000000.<body>' | openssl dgst -sha256 -hmac '<secret>'
    const body =
      '{"id":"7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11","type":"message.new"}';
    expect(
      signatureHeader("whsec_dGVzdC1zZWNyZXQtZm9yLWRvY3M", 1700000000, body),
    ).toBe(
      "t=1700000000,v1=546b7111333db66c14a96831a7bf9b6b265b05e4558dbe1978069f42cf16dcad",
    );
  });

  it("verifies for the signed body, secret and time, and for nothing else", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string(),
        fc.nat({ max: 4_000_000_000 }),
        fc.string({ minLength: 1 }),
        (secret, body, at, change) => {
          const header = signatureHeader(secret, at, body);
          expect(verifiesSignature(secret, header, body, at)).toBe(true);
          expect(verifiesSignature(secret, header, body + change, at)).toBe(
            false,
          );
          expect(verifiesSignature(secret + change, header, body, at)).toBe(
            false,
          );
          // The timestamp is signed: it cannot be refreshed.
          expect(
            verifiesSignature(
              secret,
              header.replace(`t=${at}`, `t=${at + 1}`),
              body,
              at,
            ),
          ).toBe(false);
          expect(verifiesSignature(secret, header, body, at + 301)).toBe(false);
        },
      ),
      fuzzParameters(100),
    );
  });
});

describe("signing secrets at rest", () => {
  const keys = compileSigningKeys(TEST_SIGNING_KEYS);
  const endpoint = "0b6f0f0e-58a5-4c0b-9d8e-0c3f1f6f9a01";

  it("open again under the same keys and endpoint, and are not stored as text", () => {
    const secret = generateWebhookSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const sealed = sealWebhookSecret(keys, endpoint, secret);
    expect(sealed.kid).toBe("test");
    expect(sealed.sealed).not.toContain(secret.slice(6));
    expect(openWebhookSecret(keys, endpoint, sealed)).toBe(secret);
    // Sealed twice, the text differs: a fresh nonce each time.
    expect(sealWebhookSecret(keys, endpoint, secret).sealed).not.toBe(
      sealed.sealed,
    );
  });

  it("do not open for another endpoint, another key, a missing key or changed text", () => {
    const secret = generateWebhookSecret();
    const sealed = sealWebhookSecret(keys, endpoint, secret);
    const otherKey = compileSigningKeys({
      active: "test",
      keys: { test: randomBytes(32).toString("hex") },
    });
    const flipped = Buffer.from(sealed.sealed, "base64url");
    flipped[flipped.length - 1]! ^= 1;
    for (const opened of [
      openWebhookSecret(keys, randomUUID(), sealed),
      openWebhookSecret(otherKey, endpoint, sealed),
      openWebhookSecret(keys, endpoint, { ...sealed, kid: "retired" }),
      openWebhookSecret(keys, endpoint, { ...sealed, kid: "__proto__" }),
      openWebhookSecret(keys, endpoint, {
        ...sealed,
        sealed: flipped.toString("base64url"),
      }),
      openWebhookSecret(keys, endpoint, { ...sealed, sealed: "" }),
    ])
      expect(opened).toBeUndefined();
  });
});

describe("event data", () => {
  // What the outbox dispatcher and the triggers record (sql/017).
  const stored = {
    channel_id: "c-1",
    channel_type: "support",
    message: {
      id: 7,
      channel_id: "c-1",
      sender_id: "ana",
      type: "file",
      custom_type: null,
      parent_id: 3,
      client_msg_id: "m-1",
      created_at: "2026-11-02T10:20:30.123456+00:00",
      updated_at: "2026-11-02T10:20:30.123456+00:00",
      content: "the body",
      metadata: { order: "A-17" },
      attachments: [{ id: 1, file_name: "scan.pdf" }],
      // Not a field the wire names.
      search_vector: "'bodi':2",
    },
    user_id: "ben",
    role: "member",
    joined_at: "2026-11-02T10:20:31+00:00",
    at: "2026-11-02T10:20:32+00:00",
    sequence: 2,
    action: "approve",
    data: { note: "private" },
    internal: "never sent",
  };
  const CONTENT = ["the body", "A-17", "scan.pdf", "approve", "private"];

  it("carries routing fields only, for every event, without include_content", () => {
    for (const type of WEBHOOK_EVENT_TYPES) {
      const text = JSON.stringify(
        renderEventData(type, stored, { includeContent: false }),
      );
      for (const secret of [...CONTENT, "never sent", "bodi"])
        expect(text, type).not.toContain(secret);
    }
    expect(
      renderEventData("message.new", stored, {
        includeContent: false,
        offlineUserIds: ["ben"],
      }),
    ).toEqual({
      channel_id: "c-1",
      channel_type: "support",
      message: {
        id: 7,
        channel_id: "c-1",
        sender_id: "ana",
        type: "file",
        custom_type: null,
        parent_id: 3,
        client_msg_id: "m-1",
        created_at: "2026-11-02T10:20:30.123Z",
        updated_at: "2026-11-02T10:20:30.123Z",
      },
      offline_user_ids: ["ben"],
    });
    expect(
      renderEventData("card.actioned", stored, { includeContent: false }),
    ).toMatchObject({
      user_id: "ben",
      sequence: 2,
      at: "2026-11-02T10:20:32.000Z",
    });
    expect(
      renderEventData("participant.joined", stored, { includeContent: false }),
    ).toEqual({
      channel_id: "c-1",
      channel_type: "support",
      user_id: "ben",
      role: "member",
      joined_at: "2026-11-02T10:20:31.000Z",
    });
  });

  it("adds content with include_content, but never to a deletion or beyond the named fields", () => {
    const created = renderEventData("message.new", stored, {
      includeContent: true,
    });
    expect(created["message"]).toMatchObject({
      content: "the body",
      metadata: { order: "A-17" },
      attachments: [{ id: 1, file_name: "scan.pdf" }],
    });
    expect(
      renderEventData("card.actioned", stored, { includeContent: true }),
    ).toMatchObject({ action: "approve", data: { note: "private" } });
    const deleted = JSON.stringify(
      renderEventData("message.deleted", stored, { includeContent: true }),
    );
    for (const secret of CONTENT) expect(deleted).not.toContain(secret);
    for (const type of WEBHOOK_EVENT_TYPES)
      expect(
        JSON.stringify(renderEventData(type, stored, { includeContent: true })),
      ).not.toMatch(/never sent|search_vector/);
  });

  it("is wrapped in the envelope: id, type, application_id, created_at, data", () => {
    const body = encodeEvent({
      id: "e-1",
      type: "participant.left",
      applicationId: "alpha",
      createdAt: new Date("2026-11-02T10:20:30.000Z"),
      data: { channel_id: "c-1", user_id: "ben" },
    });
    expect(body).toBe(
      '{"id":"e-1","type":"participant.left","application_id":"alpha","created_at":"2026-11-02T10:20:30.000Z","data":{"channel_id":"c-1","user_id":"ben"}}',
    );
  });
});

describe("destinations", () => {
  const production = { allowPrivateNetworks: false, requireHttps: true };
  const development = { allowPrivateNetworks: true, requireHttps: false };

  it("calls public only what is neither loopback, private, link-local, reserved nor an IPv6 form of those", () => {
    for (const address of [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.1",
      "172.31.255.255",
      "192.168.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
    ])
      expect(isPublicAddress({ address, family: 4 }), address).toBe(false);
    for (const address of [
      "::1",
      "::",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "::ffff:a9fe:a9fe",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
      "fd00:ec2::254",
      "fe80::1",
      "ff02::1",
    ])
      expect(isPublicAddress({ address, family: 6 }), address).toBe(false);
    for (const address of ["93.184.216.34", "8.8.8.8", "172.32.0.1"])
      expect(isPublicAddress({ address, family: 4 }), address).toBe(true);
    for (const address of ["2606:4700:4700::1111", "::ffff:8.8.8.8"])
      expect(isPublicAddress({ address, family: 6 }), address).toBe(true);
  });

  it("never reaches a cloud metadata service, also where private networks are allowed", () => {
    const metadata: ReadonlyArray<NetworkAddress> = [
      // AWS, GCP, Azure and Oracle (link-local).
      { address: "169.254.169.254", family: 4 },
      { address: "::ffff:169.254.169.254", family: 6 },
      // Oracle Cloud's secondary address (IETF protocol assignments).
      { address: "192.0.0.192", family: 4 },
      { address: "::ffff:192.0.0.192", family: 6 },
      // Alibaba Cloud: inside carrier-grade NAT space, which private
      // networks otherwise include.
      { address: "100.100.100.200", family: 4 },
      { address: "::ffff:100.100.100.200", family: 6 },
      { address: "::ffff:6464:64c8", family: 6 },
      { address: "64:ff9b::6464:64c8", family: 6 },
      // IPv6 metadata services in unique local space, which private
      // networks otherwise include: AWS, GCP (IPv6-only instances) and
      // Oracle Cloud (IPv6-only VNICs).
      { address: "fd00:ec2::254", family: 6 },
      { address: "fd20:ce::254", family: 6 },
      { address: "fd20:00ce:0000::0254", family: 6 },
      { address: "fd00:c1::a9fe:a9fe", family: 6 },
      // Azure's WireServer: a public address that answers only inside
      // Azure, with the VM agent's goal state.
      { address: "168.63.129.16", family: 4 },
      { address: "::ffff:168.63.129.16", family: 6 },
      { address: "64:ff9b::a83f:8110", family: 6 },
    ];
    for (const address of metadata) {
      expect(isPublicAddress(address), address.address).toBe(false);
      expect(isPrivateAddress(address), address.address).toBe(false);
      for (const rules of [production, development])
        expect(mayReach(address, rules), address.address).toBe(false);
    }
    // Its neighbours in carrier-grade NAT space stay private.
    for (const address of ["100.100.100.199", "100.100.100.201", "100.64.0.1"])
      expect(mayReach({ address, family: 4 }, development), address).toBe(true);
    // And the unique local neighbours of the IPv6 ones: a VPC's own ULA
    // addresses (GCP numbers them from fd20::/20).
    for (const address of ["fd20:ce::253", "fd20:ce:1::254", "fd00:c1::1"])
      expect(mayReach({ address, family: 6 }, development), address).toBe(true);
    expect(mayReach({ address: "168.63.129.17", family: 4 }, production)).toBe(
      true,
    );
  });

  it("refuses a URL by its own text before any lookup", () => {
    const refused: ReadonlyArray<readonly [string, string]> = [
      ["http://hooks.example.com/x", "https_required"],
      ["https://user:pw@hooks.example.com/x", "credentials_in_url"],
      ["https://:pw@hooks.example.com/x", "credentials_in_url"],
      ["ftp://hooks.example.com/x", "invalid_url"],
      ["file:///etc/passwd", "invalid_url"],
      ["hooks.example.com/x", "invalid_url"],
      ["", "invalid_url"],
      [`https://hooks.example.com/${"p".repeat(2048)}`, "invalid_url"],
      ["https://localhost/x", "non_public_address"],
      ["https://LOCALHOST/x", "non_public_address"],
      ["https://app.localhost:8443/x", "non_public_address"],
      ["https://127.0.0.1/x", "non_public_address"],
      // Forms the URL parser reads as 127.0.0.1.
      ["https://2130706433/x", "non_public_address"],
      ["https://0x7f.0.0.1/x", "non_public_address"],
      ["https://0177.0.0.1/x", "non_public_address"],
      ["https://127.1/x", "non_public_address"],
      ["https://[::1]:9443/x", "non_public_address"],
      ["https://[::ffff:192.168.0.1]/x", "non_public_address"],
      ["https://169.254.169.254/latest/meta-data/", "non_public_address"],
    ];
    for (const [url, problem] of refused)
      expect(parseDestination(url, production), url).toBe(problem);
    expect(
      parseDestination(
        "https://hooks.example.com:8443/kithwire?x=1",
        production,
      ),
    ).toMatchObject({ host: "hooks.example.com" });
    expect(
      parseDestination("https://[2606:4700:4700::1111]/x", production),
    ).toMatchObject({ host: "2606:4700:4700::1111" });
  });

  it("accepts http and private addresses only where the deployment allows private networks", () => {
    for (const url of [
      "http://127.0.0.1:3001/kithwire/webhook",
      "http://localhost:3001/hook",
      "http://push.internal/hook",
      "https://10.0.0.5/hook",
    ])
      expect(typeof parseDestination(url, development), url).toBe("object");
    // Credentials in a URL would be stored and listed as text.
    expect(parseDestination("http://u:p@localhost/hook", development)).toBe(
      "credentials_in_url",
    );
  });

  it("refuses link-local and metadata addresses even where private networks are allowed", () => {
    for (const url of [
      "http://169.254.169.254/latest/meta-data",
      "http://[fd00:ec2::254]/latest",
      "http://[fe80::1]/hook",
      "http://[::ffff:169.254.169.254]/hook",
      "http://0.0.0.0/hook",
      "http://224.0.0.1/hook",
    ])
      expect(parseDestination(url, development), url).toBe(
        "non_public_address",
      );
    for (const [address, family] of [
      ["169.254.10.1", 4],
      ["fd00:ec2::254", 6],
      ["::ffff:169.254.169.254", 6],
    ] as const)
      expect(mayReach({ address, family }, development), address).toBe(false);
    for (const [address, family] of [
      ["127.0.0.1", 4],
      ["10.1.2.3", 4],
      ["fd12:3456::1", 6],
      ["::1", 6],
    ] as const) {
      expect(mayReach({ address, family }, development), address).toBe(true);
      expect(mayReach({ address, family }, production), address).toBe(false);
    }
    expect(mayReach({ address: "1.1.1.1", family: 4 }, production)).toBe(true);
  });

  // Review of PR #94, finding 1: the override opened every non-public range
  // but the few listed beside it, and the default list missed RFC 8215.
  it("keeps translation, embedding, reserved and documentation ranges refused in both modes", () => {
    const never: ReadonlyArray<readonly [string, 4 | 6]> = [
      // NAT64: the well-known prefix and the local-use one (RFC 8215).
      ["64:ff9b::7f00:1", 6],
      ["64:ff9b::a00:1", 6],
      ["64:ff9b:1::a00:1", 6],
      ["64:ff9b:1:ffff::1", 6],
      // 6to4 and Teredo carry an IPv4 address the IPv4 rules cannot see.
      ["2002:7f00:1::", 6],
      ["2002:a00:1::1", 6],
      ["2001:0:4136:e378:8000:63bf:f5ff:fffe", 6],
      // IPv4-compatible (deprecated): ::127.0.0.1, ::10.0.0.1.
      ["::7f00:1", 6],
      ["::a00:1", 6],
      // Documentation, benchmarking, discard, site-local, protocol ranges.
      ["2001:db8::1", 6],
      ["3fff::1", 6],
      ["2001:2::1", 6],
      ["100::1", 6],
      ["fec0::1", 6],
      ["ff05::2", 6],
      ["::", 6],
      ["192.0.2.10", 4],
      ["198.51.100.7", 4],
      ["203.0.113.9", 4],
      ["198.18.0.1", 4],
      ["192.0.0.8", 4],
      ["192.88.99.1", 4],
      ["0.1.2.3", 4],
      ["240.0.0.1", 4],
      ["255.255.255.255", 4],
      ["::ffff:192.0.2.10", 6],
      ["::ffff:0.0.0.0", 6],
    ];
    for (const [address, family] of never) {
      expect(mayReach({ address, family }, production), address).toBe(false);
      expect(mayReach({ address, family }, development), address).toBe(false);
    }
    for (const url of [
      "http://[64:ff9b:1::a00:1]/hook",
      "http://[64:ff9b::7f00:1]/hook",
      "http://[2002:7f00:1::]/hook",
      "http://[::127.0.0.1]/hook",
      "http://[2001:db8::1]/hook",
      "http://192.0.2.10/hook",
    ])
      expect(parseDestination(url, development), url).toBe(
        "non_public_address",
      );
  });

  it("opens exactly loopback and the private ranges with the override", () => {
    const privateOnly: ReadonlyArray<readonly [string, 4 | 6]> = [
      ["127.0.0.1", 4],
      ["127.255.255.254", 4],
      ["10.255.0.1", 4],
      ["172.16.0.1", 4],
      ["172.31.255.254", 4],
      ["192.168.1.1", 4],
      // Carrier-grade NAT space: where overlay networks number their hosts.
      ["100.64.0.1", 4],
      ["::1", 6],
      ["fc00::1", 6],
      ["fd12:3456:789a::1", 6],
      ["::ffff:10.0.0.1", 6],
      ["::ffff:127.0.0.1", 6],
    ];
    for (const [address, family] of privateOnly) {
      expect(mayReach({ address, family }, development), address).toBe(true);
      expect(mayReach({ address, family }, production), address).toBe(false);
    }
    const publicEverywhere: ReadonlyArray<readonly [string, 4 | 6]> = [
      ["93.184.216.34", 4],
      ["172.32.0.1", 4],
      ["100.128.0.1", 4],
      ["2606:4700:4700::1111", 6],
      ["2a00:1450:4001:81b::200e", 6],
      ["::ffff:8.8.8.8", 6],
    ];
    for (const [address, family] of publicEverywhere) {
      expect(mayReach({ address, family }, development), address).toBe(true);
      expect(mayReach({ address, family }, production), address).toBe(true);
    }
  });
});

describe("the retry schedule", () => {
  it("doubles from ten seconds up to its cap", () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([
      RETRY_BASE_MS,
      2 * RETRY_BASE_MS,
      4 * RETRY_BASE_MS,
      8 * RETRY_BASE_MS,
    ]);
    expect(retryDelayMs(13)).toBe(RETRY_CAP_MS);
    expect(retryDelayMs(60)).toBe(RETRY_CAP_MS);
    // Twelve attempts: the eleven waits between them add up to between 2.8
    // and 5.7 hours (each is between half and all of its longest).
    const longest = Array.from({ length: 11 }, (_, n) => retryDelayMs(n + 1));
    expect(
      longest.reduce((sum, wait) => sum + wait, 0) / 3_600_000,
    ).toBeCloseTo(5.69, 2);
  });

  it("gives one endpoint a quarter of a gateway's delivery slots, at least one", () => {
    expect([1, 2, 4, 5, 16, 64].map(endpointConcurrency)).toEqual([
      1, 1, 1, 2, 4, 16,
    ]);
  });
});
