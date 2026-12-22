import { useQuery } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useAdminClient } from "@/api/context";
import { Providers } from "@/app/providers";
import { ConsoleShell } from "@/components/shell/console-shell";
import { ApplicationsList } from "@/features/applications/applications-list";
import { SetPasswordForm } from "@/features/auth/set-password-form";
import { SignInForm } from "@/features/auth/sign-in-form";
import { useMe } from "@/hooks/use-me";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { fakeAdminApi, type RecordedRequest } from "./helpers/fake-admin-api";
import { navigation } from "./helpers/navigation";
import { operator } from "./helpers/render";

/** Renders under the Console's own providers, over an in-memory gateway. */
function renderWithGateway(ui: ReactNode, routes: Record<string, unknown>) {
  const api = fakeAdminApi(routes);
  render(<Providers fetch={api.fetch}>{ui}</Providers>);
  return api;
}

const renderShell = (routes: Record<string, unknown>) =>
  renderWithGateway(
    <ConsoleShell>
      <p>Page body</p>
    </ConsoleShell>,
    routes,
  );

const authRequests = (api: { requests: RecordedRequest[] }) =>
  api.requests.filter((request) => request.path.startsWith("/api/auth/"));

const PASSWORD = "correct horse battery";

describe("Console shell", () => {
  it("sends a signed-out visitor to sign in", async () => {
    renderShell({
      "GET /me": { status: 401, body: { error: "Unauthorized" } },
    });
    await waitFor(() => expect(navigation.current).toBe("/sign-in/"));
    expect(screen.queryByText("Page body")).toBeNull();
  });

  it("renders the page for a signed-in Operator and extends the rolling session via get-session", async () => {
    const api = renderShell({
      "GET /me": operator([], true),
      "GET /applications": { items: [], next_cursor: null },
      "GET /api/auth/get-session": {
        session: { id: "s-1", userId: "op-1" },
        user: { id: "op-1", email: "ops@example.com" },
      },
    });
    expect(await screen.findByText("Page body")).toBeTruthy();
    expect(screen.getByText(strings.nav.owner)).toBeTruthy();
    expect(navigation.current).toBeUndefined();
    await waitFor(() =>
      expect(
        authRequests(api).some(
          (req) =>
            req.method === "GET" &&
            req.path === "/api/auth/get-session" &&
            req.credentials === "include" &&
            req.headers["x-kithwire-console"] === "1",
        ),
      ).toBe(true),
    );
  });

  it("preserves a safe ?next= path on 401 redirect", async () => {
    window.history.replaceState(null, "", "/console/users/?app=sure");
    try {
      renderShell({
        "GET /me": { status: 401, body: { error: "Unauthorized" } },
      });
      await waitFor(() =>
        expect(navigation.current).toBe(
          "/sign-in/?next=%2Fconsole%2Fusers%2F%3Fapp%3Dsure",
        ),
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("still lets the Operator sign out when the Operator cannot be loaded", async () => {
    const user = userEvent.setup();
    const api = renderShell({
      "GET /me": { status: 403, body: { error: "Cross-origin request" } },
      "POST /api/auth/sign-out": { success: true },
    });
    expect(await screen.findByText(/Cross-origin request/)).toBeTruthy();
    expect(screen.queryByText("Page body")).toBeNull();
    await user.click(
      screen.getByRole("button", { name: strings.auth.signOut }),
    );
    await waitFor(() => expect(navigation.current).toBe("/sign-in/"));
    expect(authRequests(api).map((request) => request.method)).toEqual([
      "POST",
    ]);
    expect(authRequests(api)[0]?.path).toBe("/api/auth/sign-out");
  });

  it("redirects to sign-in with ?next= when get-session returns HTTP 200 null", async () => {
    window.history.replaceState(null, "", "/console/channels/?app=sure");
    try {
      renderShell({
        "GET /me": operator([], true),
        "GET /applications": { items: [], next_cursor: null },
        "GET /api/auth/get-session": { status: 200, body: null },
      });
      await waitFor(() =>
        expect(navigation.current).toBe(
          "/sign-in/?next=%2Fconsole%2Fchannels%2F%3Fapp%3Dsure",
        ),
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("keeps the UI intact when get-session fails with a 500 transient error", async () => {
    renderShell({
      "GET /me": operator([], true),
      "GET /applications": { items: [], next_cursor: null },
      "GET /api/auth/get-session": {
        status: 500,
        body: { error: "Temporary outage" },
      },
    });
    expect(await screen.findByText("Page body")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByText(strings.nav.owner)).toBeTruthy(),
    );
    expect(navigation.current).toBeUndefined();
  });

  it("clears cache and reloads /me when get-session reports a different operator identity", async () => {
    let meCalls = 0;
    renderShell({
      "GET /me": () => {
        meCalls += 1;
        return meCalls === 1
          ? operator([], true)
          : {
              id: "op-2",
              email: "other@example.com",
              name: "Other Operator",
              is_owner: false,
              roles: [],
            };
      },
      "GET /applications": { items: [], next_cursor: null },
      "GET /api/auth/get-session": {
        session: { id: "s-2", userId: "op-2" },
        user: { id: "op-2", email: "other@example.com" },
      },
    });

    expect(await screen.findByText("Other Operator")).toBeTruthy();
    expect(meCalls).toBeGreaterThanOrEqual(2);
    expect(navigation.current).toBeUndefined();
  });

  it("purges operator-scoped caches (including an application named 'me') when /me resolves a different operator before get-session", async () => {
    const user = userEvent.setup();
    let currentOperator: "op-1" | "op-2" = "op-1";

    function RefetchMeTrigger() {
      const me = useMe();
      const client = useAdminClient();
      const meAppUsers = useQuery({
        queryKey: keys.users("me"),
        queryFn: ({ signal }) => client.listUsers("me", {}, { signal }),
      });
      return (
        <div>
          <button type="button" onClick={() => void me.refetch()}>
            Refetch me
          </button>
          <p>{meAppUsers.data?.items[0]?.nickname ?? "no-me-user"}</p>
        </div>
      );
    }

    renderWithGateway(
      <ConsoleShell>
        <RefetchMeTrigger />
        <ApplicationsList />
      </ConsoleShell>,
      {
        "GET /me": () =>
          currentOperator === "op-1"
            ? operator([], true)
            : {
                id: "op-2",
                email: "second@example.com",
                name: "Second Operator",
                is_owner: false,
                roles: [],
              },
        "GET /applications/me/users": () => ({
          items: [
            {
              id: currentOperator === "op-1" ? "u-1" : "u-2",
              nickname:
                currentOperator === "op-1"
                  ? "Op1 MeApp User"
                  : "Op2 MeApp User",
              profile_url: null,
              metadata: {},
              status: "active",
              rate_limit_multiplier: 1,
              created_at: "2026-10-12T00:00:00Z",
              updated_at: "2026-10-12T00:00:00Z",
            },
          ],
          next_cursor: null,
        }),
        "GET /applications": () => ({
          items:
            currentOperator === "op-1"
              ? [
                  {
                    id: "me",
                    name: "Op 1 Secret App",
                    session_ttl_seconds: 3600,
                    session_max_ttl_seconds: 86400,
                    created_at: "2026-10-12T00:00:00Z",
                    updated_at: "2026-10-12T00:00:00Z",
                  },
                ]
              : [
                  {
                    id: "op2-app",
                    name: "Op 2 Public App",
                    session_ttl_seconds: 3600,
                    session_max_ttl_seconds: 86400,
                    created_at: "2026-10-12T00:00:00Z",
                    updated_at: "2026-10-12T00:00:00Z",
                  },
                ],
          next_cursor: null,
        }),
        "GET /api/auth/get-session": () => ({
          session: { id: `s-${currentOperator}`, userId: currentOperator },
          user: { id: currentOperator },
        }),
      },
    );

    expect(await screen.findByText("Op 1 Secret App")).toBeTruthy();
    expect(await screen.findByText("Op1 MeApp User")).toBeTruthy();

    // Cross-tab account switch where /me refetches first and matches get-session.
    currentOperator = "op-2";
    await user.click(screen.getByRole("button", { name: "Refetch me" }));

    expect(await screen.findByText("Second Operator")).toBeTruthy();
    expect(await screen.findByText("Op 2 Public App")).toBeTruthy();
    expect(await screen.findByText("Op2 MeApp User")).toBeTruthy();
    expect(screen.queryByText("Op 1 Secret App")).toBeNull();
    expect(screen.queryByText("Op1 MeApp User")).toBeNull();
  });

  it("does not overwrite ?next= on staggered 401 responses while already redirecting", async () => {
    window.history.replaceState(null, "", "/console/users/?app=sure");
    try {
      const api = fakeAdminApi({
        "GET /me": { status: 401, body: { error: "Unauthorized" } },
        "GET /applications": { status: 401, body: { error: "Unauthorized" } },
      });
      render(
        <Providers fetch={api.fetch}>
          <ConsoleShell>
            <p>Page body</p>
          </ConsoleShell>
        </Providers>,
      );
      await waitFor(() =>
        expect(navigation.visited).toEqual([
          "/sign-in/?next=%2Fconsole%2Fusers%2F%3Fapp%3Dsure",
        ]),
      );
      // Simulate location changing to /console/sign-in/ and a staggered 401 firing.
      window.history.replaceState(null, "", "/console/sign-in/");
      await api.fetch("/admin/v1/applications", { method: "GET" });
      expect(navigation.visited).toEqual([
        "/sign-in/?next=%2Fconsole%2Fusers%2F%3Fapp%3Dsure",
      ]);
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("labels the Quick Jump button explicitly and closes the mobile drawer on desktop breakpoint", async () => {
    const user = userEvent.setup();
    const listeners: Array<(event: MediaQueryListEvent) => void> = [];
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: (
          _type: string,
          listener: (event: MediaQueryListEvent) => void,
        ) => {
          listeners.push(listener);
        },
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList;

    try {
      renderShell({
        "GET /me": operator([], true),
        "GET /applications": { items: [], next_cursor: null },
        "GET /api/auth/get-session": {
          session: { id: "s-1", userId: "op-1" },
          user: { id: "op-1" },
        },
      });
      expect(await screen.findByText("Page body")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: strings.common.quickJump }),
      ).toBeTruthy();

      await user.click(
        screen.getByRole("button", { name: strings.common.openMenu }),
      );
      expect(screen.getByRole("dialog")).toBeTruthy();

      act(() => {
        for (const listener of listeners) {
          listener({ matches: true } as MediaQueryListEvent);
        }
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("blocks Cmd/Ctrl+K while another dialog is open and paginates apps inside CommandPalette", async () => {
    const user = userEvent.setup();
    renderShell({
      "GET /me": operator([], true),
      "GET /applications": (req: RecordedRequest) =>
        req.query.get("cursor") === "page-2"
          ? {
              items: [
                {
                  id: "beta",
                  name: "Beta App",
                  session_ttl_seconds: 3600,
                  session_max_ttl_seconds: 86400,
                  created_at: "",
                  updated_at: "",
                },
              ],
              next_cursor: null,
            }
          : {
              items: [
                {
                  id: "alpha",
                  name: "Alpha App",
                  session_ttl_seconds: 3600,
                  session_max_ttl_seconds: 86400,
                  created_at: "",
                  updated_at: "",
                },
              ],
              next_cursor: "page-2",
            },
      "GET /api/auth/get-session": {
        session: { id: "s-1", userId: "op-1" },
        user: { id: "op-1" },
      },
    });
    expect(await screen.findByText("Page body")).toBeTruthy();

    // While another dialog is present, Cmd/Ctrl+K must NOT open CommandPalette.
    const blocker = document.createElement("div");
    blocker.setAttribute("role", "alertdialog");
    document.body.appendChild(blocker);
    try {
      await user.keyboard("{Control>}k{/Control}");
      expect(
        screen.queryByPlaceholderText(strings.common.quickJump),
      ).toBeNull();
    } finally {
      blocker.remove();
    }

    // With no blocking dialog, Ctrl+K opens CommandPalette and Load more fetches page 2.
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog");
    expect(within(palette).getByText("Alpha App")).toBeTruthy();
    await user.click(
      within(palette).getByRole("button", { name: strings.common.loadMore }),
    );
    expect(await within(palette).findByText("Beta App")).toBeTruthy();
  });
});

describe("Sign-in page", () => {
  const fillIn = async (password: string) => {
    const user = userEvent.setup();
    await user.type(
      screen.getByLabelText(strings.auth.email),
      "ops@example.com",
    );
    await user.type(screen.getByLabelText(strings.auth.password), password);
    await user.click(screen.getByRole("button", { name: strings.auth.signIn }));
  };

  it("signs in with the email and password and opens the Console", async () => {
    const api = renderWithGateway(<SignInForm />, {
      "POST /api/auth/sign-in/email": {
        redirect: false,
        token: "session-token",
        user: { id: "op-1", email: "ops@example.com", name: "Ops" },
      },
    });
    await fillIn(PASSWORD);
    await waitFor(() => expect(navigation.current).toBe("/"));
    const [request] = authRequests(api).filter(
      (sent) => sent.path === "/api/auth/sign-in/email",
    );
    expect(request?.method).toBe("POST");
    expect(request?.body).toMatchObject({
      email: "ops@example.com",
      password: PASSWORD,
    });
  });

  it("returns to a safe ?next= Console path after sign-in and ignores unsafe open redirects", async () => {
    navigation.reset("/sign-in/", { next: "/console/users/?app=sure" });
    const { unmount } = render(
      <Providers
        fetch={
          fakeAdminApi({
            "POST /api/auth/sign-in/email": {
              redirect: false,
              token: "session-token",
              user: { id: "op-1", email: "ops@example.com", name: "Ops" },
            },
          }).fetch
        }
      >
        <SignInForm />
      </Providers>,
    );
    await fillIn(PASSWORD);
    await waitFor(() => expect(navigation.current).toBe("/users/?app=sure"));
    unmount();

    navigation.reset("/sign-in/", { next: "https://evil.example/console/" });
    renderWithGateway(<SignInForm />, {
      "POST /api/auth/sign-in/email": {
        redirect: false,
        token: "session-token",
        user: { id: "op-1", email: "ops@example.com", name: "Ops" },
      },
    });
    await fillIn(PASSWORD);
    await waitFor(() => expect(navigation.current).toBe("/"));
  });

  it("shows the refusal and stays on the page when the password is wrong", async () => {
    renderWithGateway(<SignInForm />, {
      "POST /api/auth/sign-in/email": {
        status: 401,
        body: {
          code: "INVALID_EMAIL_OR_PASSWORD",
          message: "Invalid email or password",
        },
      },
    });
    await fillIn("wrong password");
    expect(await screen.findByText("Invalid email or password")).toBeTruthy();
    expect(navigation.current).toBeUndefined();
    expect(
      screen.getByRole("button", { name: strings.auth.signIn }),
    ).toBeTruthy();
  });
});

describe("Set password page", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  // A set-password link carries its token in the fragment, which a browser
  // sends to no server and no proxy logs.
  const openLink = (token?: string) => {
    window.history.replaceState(
      null,
      "",
      token === undefined ? "/set-password/" : `/set-password/#token=${token}`,
    );
    navigation.reset("/set-password/", {});
  };

  const choose = async (password: string, confirmation = password) => {
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(strings.auth.newPassword), password);
    await user.type(
      screen.getByLabelText(strings.auth.confirmPassword),
      confirmation,
    );
    await user.click(
      screen.getByRole("button", { name: strings.auth.setPassword }),
    );
  };

  it("asks for a new link when opened without a token", () => {
    openLink();
    renderWithGateway(<SetPasswordForm />, {});
    expect(screen.getByText(strings.auth.missingToken)).toBeTruthy();
    expect(screen.queryByLabelText(strings.auth.newPassword)).toBeNull();
  });

  it("takes the token out of the address before it asks the gateway anything", async () => {
    openLink("t-1");
    const api = renderWithGateway(<SetPasswordForm />, {});
    expect(await screen.findByLabelText(strings.auth.newPassword)).toBeTruthy();
    expect(window.location.hash).toBe("");
    expect(window.location.href).not.toContain("t-1");
    expect(window.location.pathname).toBe("/set-password/");
    expect(api.requests).toEqual([]);
  });

  it("does not read a token from the query, where a proxy would log it", () => {
    window.history.replaceState(null, "", "/set-password/?token=t-1");
    navigation.reset("/set-password/", { token: "t-1" });
    renderWithGateway(<SetPasswordForm />, {});
    expect(screen.getByText(strings.auth.missingToken)).toBeTruthy();
    expect(screen.queryByLabelText(strings.auth.newPassword)).toBeNull();
  });

  it("sets the password with the link's token, sent only in the request body", async () => {
    openLink("t-1");
    const api = renderWithGateway(<SetPasswordForm />, {
      "POST /api/auth/reset-password": { status: true },
    });
    await screen.findByLabelText(strings.auth.newPassword);
    await choose(PASSWORD);
    expect(await screen.findByText(strings.auth.setPasswordDone)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: strings.auth.goToSignIn }),
    ).toBeTruthy();
    const [request] = authRequests(api);
    expect(request?.path).toBe("/api/auth/reset-password");
    expect(request?.body).toMatchObject({
      token: "t-1",
      newPassword: PASSWORD,
    });
    expect(api.requests.map(({ path }) => path).join(" ")).not.toContain("t-1");
    expect(window.location.href).not.toContain("t-1");
    expect(window.location.pathname).toBe("/set-password/");
  });

  it("says the link is spent when the gateway refuses the token, which stays out of the address", async () => {
    openLink("t-used");
    const api = renderWithGateway(<SetPasswordForm />, {
      "POST /api/auth/reset-password": {
        status: 400,
        body: { code: "INVALID_TOKEN", message: "Invalid token" },
      },
    });
    await screen.findByLabelText(strings.auth.newPassword);
    await choose(PASSWORD);
    expect(
      await screen.findByText(strings.auth.setPasswordFailed),
    ).toBeTruthy();
    expect(window.location.href).not.toContain("t-used");
    // The page still holds the token: a second try needs no new link.
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: strings.auth.setPassword }));
    await waitFor(() => expect(authRequests(api)).toHaveLength(2));
    expect(authRequests(api)[1]?.body).toMatchObject({ token: "t-used" });
  });

  it("sends nothing while the two passwords differ", async () => {
    openLink("t-1");
    const api = renderWithGateway(<SetPasswordForm />, {});
    await screen.findByLabelText(strings.auth.newPassword);
    await choose(PASSWORD, `${PASSWORD}!`);
    expect(screen.getByText(strings.auth.passwordsDiffer)).toBeTruthy();
    expect(authRequests(api)).toEqual([]);
  });

  it("distinguishes 429 rate limits and 5xx server failures from invalid link errors", async () => {
    openLink("t-rate");
    const { unmount } = render(
      <Providers
        fetch={
          fakeAdminApi({
            "POST /api/auth/reset-password": {
              status: 429,
              body: { message: "Too many requests" },
            },
          }).fetch
        }
      >
        <SetPasswordForm />
      </Providers>,
    );
    await screen.findByLabelText(strings.auth.newPassword);
    await choose(PASSWORD);
    expect(
      await screen.findByText(strings.auth.setPasswordRateLimited),
    ).toBeTruthy();
    unmount();

    openLink("t-500");
    renderWithGateway(<SetPasswordForm />, {
      "POST /api/auth/reset-password": {
        status: 503,
        body: { message: "Unavailable" },
      },
    });
    await screen.findByLabelText(strings.auth.newPassword);
    await choose(PASSWORD);
    expect(
      await screen.findByText(strings.auth.setPasswordUnavailable),
    ).toBeTruthy();
  });
});
