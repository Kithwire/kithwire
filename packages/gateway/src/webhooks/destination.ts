import { promises as dns } from "node:dns";
import { BlockList, isIP } from "node:net";
import { Context, Duration, Effect, Layer, Schema } from "effect";
import { GatewayConfig } from "../config";

// Where a webhook may be sent. A URL an Operator or key chooses
// must not lend out the gateway's network position, so loopback, private,
// link-local (cloud metadata included) and other non-public addresses are
// refused when the endpoint is configured and again, on the addresses the
// request will actually connect to, at every delivery.

export const WEBHOOK_URL_MAX = 2048;
// How long configuring an endpoint waits for its name to resolve.
const CONFIGURATION_LOOKUP_TIMEOUT = Duration.seconds(2);

export interface NetworkAddress {
  readonly address: string;
  readonly family: 4 | 6;
}

type Subnet = readonly [network: string, prefix: number];

const subnets = (family: "ipv4" | "ipv6", list: ReadonlyArray<Subnet>) => {
  const blocks = new BlockList();
  for (const [network, prefix] of list)
    blocks.addSubnet(network, prefix, family);
  return blocks;
};

// Two tables, and an address is reachable only through one of them: public
// (every deployment) or private (only where WEBHOOK_ALLOW_PRIVATE_NETWORKS
// vouches for the network). Everything else is refused in both modes:
// unspecified, link-local and metadata addresses, multicast, reserved,
// documentation and benchmarking ranges, and every IPv6 form that carries an
// IPv4 address the IPv4 rules cannot see (NAT64 64:ff9b::/96 and the
// local-use 64:ff9b:1::/48 of RFC 8215, 6to4, Teredo, IPv4-compatible).

// IPv4 that is not public. An IPv4-mapped IPv6 address (::ffff:a.b.c.d) is
// checked by these same rules: BlockList reads it as the IPv4 address it
// reaches.
const IPV4_NOT_PUBLIC = subnets("ipv4", [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  // Link-local: 169.254.169.254 is the cloud metadata service.
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]);
// Loopback, RFC 1918 and carrier-grade NAT space (where overlay networks
// number their hosts): what a deployment means by its private network.
const IPV4_PRIVATE = subnets("ipv4", [
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
]);
// Cloud metadata and host services outside the link-local and reserved
// ranges, refused in both modes. AWS, GCP, Azure, Oracle and DigitalOcean
// answer on link-local 169.254.169.254, and Oracle also on 192.0.0.192:
// neither is public or private. Alibaba Cloud's is 100.100.100.200, in the
// carrier-grade NAT space private networks include; Azure's WireServer is
// 168.63.129.16, a public address that answers only inside Azure (the VM
// agent's goal state, DNS, DHCP). Sources are.
const IPV4_METADATA = subnets("ipv4", [
  ["100.100.100.200", 32],
  ["168.63.129.16", 32],
]);
const IPV4_MAPPED = subnets("ipv6", [["::ffff:0:0", 96]]);

// IPv6 is public only inside global unicast space, less the ranges assigned
// to protocols and documentation there: 2001::/23 holds Teredo (2001::/32)
// and benchmarking, 2002::/16 is 6to4.
const IPV6_GLOBAL = subnets("ipv6", [["2000::", 3]]);
const IPV6_GLOBAL_RESERVED = subnets("ipv6", [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
]);
// Loopback and unique local addresses, less the metadata services cloud
// providers put in unique local space: AWS's fd00:ec2::/32 (metadata at
// fd00:ec2::254, beside its DNS and time services), GCP's fd20:ce::254 and
// Oracle Cloud's fd00:c1::a9fe:a9fe (both for IPv6-only instances). GCP
// numbers VPCs' own unique local addresses from fd20::/20, so its metadata
// address is refused alone. Azure, Alibaba Cloud and DigitalOcean document
// no IPv6 metadata address.
const IPV6_PRIVATE = subnets("ipv6", [
  ["::1", 128],
  ["fc00::", 7],
]);
const IPV6_METADATA = subnets("ipv6", [
  ["fd00:ec2::", 32],
  ["fd20:ce::254", 128],
  ["fd00:c1::a9fe:a9fe", 128],
]);

const isMapped = ({ address, family }: NetworkAddress) =>
  family === 6 && IPV4_MAPPED.check(address, "ipv6");

export const isPublicAddress = (target: NetworkAddress) => {
  const { address, family } = target;
  if (family === 4)
    return (
      !IPV4_NOT_PUBLIC.check(address, "ipv4") &&
      !IPV4_METADATA.check(address, "ipv4")
    );
  if (isMapped(target))
    return (
      !IPV4_NOT_PUBLIC.check(address, "ipv6") &&
      !IPV4_METADATA.check(address, "ipv6")
    );
  return (
    IPV6_GLOBAL.check(address, "ipv6") &&
    !IPV6_GLOBAL_RESERVED.check(address, "ipv6")
  );
};

// Loopback or private: reachable only where the deployment allows it.
export const isPrivateAddress = (target: NetworkAddress) => {
  const { address, family } = target;
  if (family === 4)
    return (
      IPV4_PRIVATE.check(address, "ipv4") &&
      !IPV4_METADATA.check(address, "ipv4")
    );
  if (isMapped(target))
    return (
      IPV4_PRIVATE.check(address, "ipv6") &&
      !IPV4_METADATA.check(address, "ipv6")
    );
  return (
    IPV6_PRIVATE.check(address, "ipv6") && !IPV6_METADATA.check(address, "ipv6")
  );
};

export type DestinationProblem =
  | "invalid_url"
  | "https_required"
  | "credentials_in_url"
  | "non_public_address";

export class DestinationRefused extends Schema.TaggedError<DestinationRefused>()(
  "DestinationRefused",
  {
    problem: Schema.Literals([
      "invalid_url",
      "https_required",
      "credentials_in_url",
      "non_public_address",
    ]),
  },
) {}

export class NameUnresolved extends Schema.TaggedError<NameUnresolved>()(
  "NameUnresolved",
  {},
) {}

const refused = (problem: DestinationProblem) =>
  new DestinationRefused({ problem });

export interface DestinationRules {
  // WEBHOOK_ALLOW_PRIVATE_NETWORKS: the deployment vouches for its network.
  // Loopback and the private ranges, and nothing else: link-local, metadata,
  // translation and reserved addresses stay refused.
  readonly allowPrivateNetworks: boolean;
  // Production, unless private networks are allowed.
  readonly requireHttps: boolean;
}

// Whether a delivery may connect to `address` under the deployment's rules:
// a public address, or a private one where private networks are allowed.
// The override opens the private table and nothing else.
export const mayReach = (address: NetworkAddress, rules: DestinationRules) =>
  isPublicAddress(address) ||
  (rules.allowPrivateNetworks && isPrivateAddress(address));

const literalAddress = (host: string): NetworkAddress | undefined => {
  const family = isIP(host);
  return family === 4 || family === 6 ? { address: host, family } : undefined;
};

// The URL's own rules, without the network: a string the URL parser accepts
// as http(s) with no credentials, and no address or name that is local by
// definition. The parser has already normalized numeric host forms
// (`2130706433`, `0x7f.1`) to dotted decimal.
export const parseDestination = (
  value: string,
  rules: DestinationRules,
): { readonly url: URL; readonly host: string } | DestinationProblem => {
  if (value.length > WEBHOOK_URL_MAX || !URL.canParse(value))
    return "invalid_url";
  const url = new URL(value);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    return "invalid_url";
  if (url.protocol === "http:" && rules.requireHttps) return "https_required";
  if (url.username !== "" || url.password !== "") return "credentials_in_url";
  // An IPv6 literal is bracketed in a URL.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "") return "invalid_url";
  const literal = literalAddress(host);
  const local =
    literal === undefined
      ? !rules.allowPrivateNetworks &&
        (host === "localhost" || host.endsWith(".localhost"))
      : !mayReach(literal, rules);
  return local ? "non_public_address" : { url, host };
};

// Resolves a host name as the request would. A seam: tests answer for names
// that do not exist.
export class WebhookResolver extends Context.Service<
  WebhookResolver,
  {
    resolve(
      host: string,
    ): Effect.Effect<ReadonlyArray<NetworkAddress>, NameUnresolved>;
  }
>()("@kithwire/gateway/webhooks/WebhookResolver") {
  static readonly layer = Layer.succeed(
    WebhookResolver,
    WebhookResolver.of({
      resolve: (host) =>
        Effect.tryPromise({
          try: () => dns.lookup(host, { all: true }),
          catch: () => new NameUnresolved(),
        }).pipe(
          Effect.map((found) =>
            found.flatMap(({ address, family }) =>
              family === 4 || family === 6 ? [{ address, family }] : [],
            ),
          ),
        ),
    }),
  );
}

// A destination whose addresses were checked: the request connects to these
// and to nothing its name resolves to later.
export interface VettedDestination {
  readonly url: URL;
  readonly addresses: ReadonlyArray<NetworkAddress>;
}

export class WebhookDestinations extends Context.Service<
  WebhookDestinations,
  {
    // When an endpoint is configured. A name that does not resolve yet is
    // accepted: every delivery checks again.
    validate(url: string): Effect.Effect<void, DestinationRefused>;
    // At delivery: the addresses to connect to, all of them public unless
    // the deployment allows private networks.
    vet(
      url: string,
    ): Effect.Effect<VettedDestination, DestinationRefused | NameUnresolved>;
  }
>()("@kithwire/gateway/webhooks/WebhookDestinations") {
  static readonly layerNoDeps = Layer.effect(
    WebhookDestinations,
    Effect.gen(function* () {
      const config = yield* GatewayConfig;
      const resolver = yield* WebhookResolver;
      const rules: DestinationRules = {
        allowPrivateNetworks: config.webhookAllowPrivateNetworks,
        requireHttps: config.webhookRequireHttps,
      };

      const vet = Effect.fn("WebhookDestinations.vet")(function* (
        value: string,
      ) {
        const parsed = parseDestination(value, rules);
        if (typeof parsed === "string") return yield* refused(parsed);
        const literal = literalAddress(parsed.host);
        const addresses =
          literal === undefined
            ? yield* resolver.resolve(parsed.host)
            : [literal];
        if (addresses.length === 0) return yield* new NameUnresolved();
        if (!addresses.every((address) => mayReach(address, rules)))
          return yield* refused("non_public_address");
        return { url: parsed.url, addresses };
      });

      return WebhookDestinations.of({
        vet,
        validate: (url) =>
          vet(url).pipe(
            Effect.timeoutOrElse({
              duration: CONFIGURATION_LOOKUP_TIMEOUT,
              orElse: () => Effect.fail(new NameUnresolved()),
            }),
            Effect.catchTag("NameUnresolved", () => Effect.void),
            Effect.asVoid,
          ),
      });
    }),
  );

  static readonly layer = WebhookDestinations.layerNoDeps.pipe(
    Layer.provide(WebhookResolver.layer),
  );
}
