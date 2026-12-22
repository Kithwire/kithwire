import { randomUUID } from "node:crypto";
import type pg from "pg";
import { expect } from "vitest";
import { generateSetPasswordToken } from "../../src/auth/operators/set-password-token";
import { TEST_CONSOLE_ORIGIN, type TestGateway } from "./gateway";

export const OPERATOR_PASSWORD = "correct horse battery staple";

// The token of a set-password link. It is in the fragment and nowhere else: a
// browser sends a fragment to no server, so opening the link puts the token
// in no proxy's access log.
export const setPasswordLinkToken = (link: string | URL): string => {
  const url = new URL(link);
  expect(url.search).toBe("");
  expect(url.pathname).toBe("/console/set-password/");
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  if (!token) throw new Error("The link has no token in its fragment");
  return token;
};

export interface OperatorRole {
  readonly application_id: string;
  readonly role: "viewer" | "moderator" | "manager";
  readonly content_read?: boolean;
}

export interface TestOperator {
  readonly id: string;
  readonly email: string;
}

// Writes an Operator, its roles and a set-password token straight into the
// database; answers the Operator and the token.
export async function insertOperator(
  pool: pg.Pool,
  {
    email = `op-${randomUUID().slice(0, 8)}@example.com`,
    isOwner = false,
    roles = [],
  }: {
    email?: string;
    isOwner?: boolean;
    roles?: ReadonlyArray<OperatorRole>;
  } = {},
): Promise<TestOperator & { readonly token: string }> {
  const id = randomUUID();
  await pool.query(
    "INSERT INTO operators (id,name,email,email_verified,is_owner) VALUES ($1,$2,$3,false,$4)",
    [id, email, email, isOwner],
  );
  for (const role of roles)
    await pool.query(
      "INSERT INTO operator_roles (operator_id,application_id,role,content_read) VALUES ($1,$2,$3,$4)",
      [id, role.application_id, role.role, role.content_read ?? false],
    );
  const token = generateSetPasswordToken();
  await pool.query(
    "INSERT INTO operator_verifications (id,identifier,value,expires_at) VALUES ($1,$2,$3,NOW() + INTERVAL '1 day')",
    [randomUUID(), token.identifier, id],
  );
  return { id, email, token: token.token };
}

const consoleHeaders = (cookie?: string, origin = TEST_CONSOLE_ORIGIN) => ({
  "Content-Type": "application/json",
  Origin: origin,
  ...(cookie === undefined ? {} : { Cookie: cookie }),
});

// POST /api/auth/reset-password, as the Console's set-password page does.
export const setPassword = (
  gateway: TestGateway,
  token: string,
  newPassword = OPERATOR_PASSWORD,
) =>
  fetch(`${gateway.httpUrl}/api/auth/reset-password`, {
    method: "POST",
    headers: consoleHeaders(),
    body: JSON.stringify({ token, newPassword }),
  });

// The Cookie header a browser would send after the response's Set-Cookie.
export const cookieOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]!)
    .join("; ");

export const signIn = (
  gateway: TestGateway,
  email: string,
  password = OPERATOR_PASSWORD,
) =>
  fetch(`${gateway.httpUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: consoleHeaders(),
    body: JSON.stringify({ email, password }),
  });

// An Operator with a password, signed in: its Console session cookie.
export async function signedInOperator(
  gateway: TestGateway,
  pool: pg.Pool,
  options: Parameters<typeof insertOperator>[1] = {},
): Promise<TestOperator & { readonly cookie: string }> {
  const operator = await insertOperator(pool, options);
  expect((await setPassword(gateway, operator.token)).status).toBe(200);
  const response = await signIn(gateway, operator.email);
  expect(response.status, await response.clone().text()).toBe(200);
  return { id: operator.id, email: operator.email, cookie: cookieOf(response) };
}

// A Console request: the session cookie, and the Console's Origin unless
// another (or none, with null) is given.
export const consoleFetch = (
  gateway: TestGateway,
  cookie: string,
  method: string,
  path: string,
  body?: unknown,
  origin: string | null = TEST_CONSOLE_ORIGIN,
) =>
  fetch(gateway.httpUrl + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
      ...(origin === null ? {} : { Origin: origin }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
