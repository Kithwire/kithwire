import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { parseAddressRanges } from "../src/auth/operators/client-address";
import { CLIENT_ADDRESS_HEADER } from "../src/auth/operators/operator-auth-options";
import { createFixturePool, resetDatabase } from "./helpers/database";
import {
  startTestGateway,
  TEST_CONSOLE,
  TEST_CONSOLE_ORIGIN,
  type TestGateway,
} from "./helpers/gateway";
import {
  insertOperator,
  OPERATOR_PASSWORD,
  setPassword,
} from "./helpers/operators";

// Better Auth's sign-in rule: 3 requests per 10 s per client address. Its
// in-memory store is shared by every gateway of this process, so each test
// signs in as client addresses no other test uses; only the direct-client
// test is 127.0.0.1, the address of every test request's TCP peer.
const SIGN_IN_LIMIT = 3;

// The 10 s window is measured with Date.now() in this process: each test
// stops Date (timers still run), so a slow run cannot let a window lapse
// between attempts and the buckets alone decide.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const pool = createFixturePool();
let direct: TestGateway;
let proxied: TestGateway;

beforeAll(async () => {
  await resetDatabase();
  direct = await startTestGateway({
    console: { ...TEST_CONSOLE, rateLimit: true },
  });
  proxied = await startTestGateway({
    console: {
      ...TEST_CONSOLE,
      rateLimit: true,
      trustedProxies: parseAddressRanges("127.0.0.1") ?? [],
    },
  });
}, 15_000);
afterAll(async () => {
  await direct.stop();
  await proxied.stop();
  await pool.end();
});

const signIn = (
  gateway: TestGateway,
  headers: Record<string, string>,
  email = "nobody@example.com",
  password = "wrong password",
) =>
  fetch(`${gateway.httpUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: TEST_CONSOLE_ORIGIN,
      ...headers,
    },
    body: JSON.stringify({ email, password }),
  });

const statusesOf = async (
  gateway: TestGateway,
  headersOf: (attempt: number) => Record<string, string>,
) => {
  const statuses: Array<number> = [];
  for (let attempt = 0; attempt <= SIGN_IN_LIMIT; attempt++)
    statuses.push((await signIn(gateway, headersOf(attempt))).status);
  return statuses;
};

const LIMITED = [...Array<number>(SIGN_IN_LIMIT).fill(401), 429];

const sessionAddressOf = async (operatorId: string) => {
  const { rows } = await pool.query<{ ip_address: string }>(
    "SELECT ip_address FROM operator_sessions WHERE operator_id = $1",
    [operatorId],
  );
  return rows.map((row) => row.ip_address);
};

// A signed-in Operator's session address, signing in with `headers`.
const signInAddress = async (
  gateway: TestGateway,
  headers: Record<string, string>,
) => {
  const operator = await insertOperator(pool);
  expect((await setPassword(gateway, operator.token)).status).toBe(200);
  const response = await signIn(
    gateway,
    headers,
    operator.email,
    OPERATOR_PASSWORD,
  );
  expect(response.status, await response.clone().text()).toBe(200);
  return sessionAddressOf(operator.id);
};

describe("Operator sign-in from a direct client", () => {
  it("keys the client by its TCP peer, whatever forwarded or internal address it sends", async () => {
    expect(
      await signInAddress(direct, {
        "X-Forwarded-For": "198.51.100.200",
        [CLIENT_ADDRESS_HEADER]: "198.51.100.201",
      }),
    ).toEqual(["127.0.0.1"]);
    // The successful sign-in spent the first of the bucket's three.
    const statuses = await statusesOf(direct, (attempt) => ({
      "X-Forwarded-For": `198.51.100.${attempt + 1}`,
      [CLIENT_ADDRESS_HEADER]: `198.51.100.${attempt + 100}`,
    }));
    expect(statuses).toEqual([401, 401, 429, 429]);
  });
});

describe("Operator sign-in behind a trusted proxy", () => {
  it("limits each forwarded client, however much it spoofs on the left", async () => {
    expect(
      await statusesOf(proxied, (attempt) => ({
        "X-Forwarded-For": `192.0.2.${attempt}, 203.0.113.10`,
      })),
    ).toEqual(LIMITED);
    expect(
      await statusesOf(proxied, () => ({
        "X-Forwarded-For": "203.0.113.11",
      })),
    ).toEqual(LIMITED);
  });

  it("ignores a client's own copy of the internal address header", async () => {
    expect(
      await statusesOf(proxied, (attempt) => ({
        "X-Forwarded-For": "203.0.113.20",
        [CLIENT_ADDRESS_HEADER]: `192.0.2.${attempt + 50}`,
      })),
    ).toEqual(LIMITED);
  });

  it("records the forwarded client as the session's address, IPv6 by its /64", async () => {
    expect(
      await signInAddress(proxied, {
        "X-Forwarded-For": "203.0.113.30",
        [CLIENT_ADDRESS_HEADER]: "192.0.2.99",
      }),
    ).toEqual(["203.0.113.30"]);
    expect(
      await signInAddress(proxied, { "X-Forwarded-For": "2001:db8:1:2::7" }),
    ).toEqual(["2001:0db8:0001:0002:0000:0000:0000:0000"]);
  });
});
