import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Application, Policy } from "@/api/types";
import { ApplicationOverview } from "@/features/application/application-overview";
import { PolicyEditor } from "@/features/application/policy-editor";
import { SettingsForm } from "@/features/application/settings-form";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import {
  apiKey,
  channel,
  user as userFixture,
  webhook,
} from "./helpers/fixtures";
import { operator, renderPage } from "./helpers/render";

const makeApp = (
  id: string,
  overrides: Partial<Application> = {},
): Application => ({
  id,
  name: id === "alpha" ? "Alpha App" : "Beta App",
  session_ttl_seconds: id === "alpha" ? 3600 : 7200,
  session_max_ttl_seconds: 86400,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  ...overrides,
});

const makePolicy = (preset: Policy["preset"]): Policy => ({
  preset,
  allow: { member: ["message.send"], admin: [] },
  deny: { member: [], admin: [] },
});

describe("ApplicationOverview", () => {
  it("gates summary KPI cards by permissions without failing for viewers", async () => {
    const { api } = renderPage(<ApplicationOverview />, {
      me: operator([
        { application_id: "alpha", role: "viewer", content_read: false },
      ]),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "GET /applications/alpha/users": {
          items: [userFixture()],
          next_cursor: null,
        },
        "GET /applications/alpha/channels": {
          items: [channel()],
          next_cursor: null,
        },
      },
    });
    expect(await screen.findByText("Alpha App")).toBeTruthy();
    expect(screen.getByText(strings.settings.kpiUsers)).toBeTruthy();
    expect(screen.getByText(strings.settings.kpiChannels)).toBeTruthy();
    expect(screen.queryByText(strings.settings.kpiApiKeys)).toBeNull();
    expect(screen.queryByText(strings.settings.kpiWebhooks)).toBeNull();
    expect(screen.queryByText(strings.settings.kpiAudit)).toBeNull();
    expect(api.requests.some((req) => req.path.includes("audit-events"))).toBe(
      false,
    );
    expect(api.requests.some((req) => req.path.includes("api-keys"))).toBe(
      false,
    );
    expect(screen.getByText(strings.settings.quickStartTitle)).toBeTruthy();
  });

  it("shows manager counts and recent audit decisions with a link to the log", async () => {
    renderPage(<ApplicationOverview />, {
      me: operator([
        { application_id: "alpha", role: "manager", content_read: true },
      ]),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "GET /applications/alpha/api-keys": {
          items: [apiKey()],
          next_cursor: null,
        },
        "GET /applications/alpha/webhooks": {
          items: [webhook()],
          next_cursor: null,
        },
        "GET /applications/alpha/users": {
          items: [userFixture()],
          next_cursor: null,
        },
        "GET /applications/alpha/channels": {
          items: [channel()],
          next_cursor: null,
        },
        "GET /applications/alpha/audit-events": {
          items: [
            {
              id: 2,
              action: "users.read",
              decision: "allow",
              at: "2026-10-02T12:30:00Z",
            },
            {
              id: 1,
              action: "policy.write",
              target: { id: "policy-123" },
              actor_type: "operator",
              actor_id: "alex",
              request_id: "req-42",
              decision: "deny",
              at: "2026-10-02T12:00:00Z",
            },
          ],
          next_cursor: null,
        },
      },
    });
    expect(await screen.findByText(strings.settings.kpiApiKeys)).toBeTruthy();
    expect(screen.getByText(strings.settings.kpiWebhooks)).toBeTruthy();
    expect(screen.getByText(strings.settings.kpiAudit)).toBeTruthy();
    const [allowed, denied] = await screen.findAllByRole("listitem");
    if (!allowed || !denied) throw new Error("Expected both recent events");
    expect(within(allowed).getByText("users.read")).toBeTruthy();
    expect(
      within(allowed).getByText(strings.audit.decisions.allow),
    ).toBeTruthy();
    expect(within(denied).getByText("policy.write")).toBeTruthy();
    expect(within(denied).getByText(strings.audit.decisions.deny)).toBeTruthy();
    const log = screen.getByRole("link", { name: strings.settings.allEvents });
    expect(log.getAttribute("href")).toBe("/audit?app=alpha");
    const user = userEvent.setup();
    await user.click(within(denied).getByRole("button"));
    const inspector = within(screen.getByRole("dialog"));
    expect(inspector.getByText("req-42")).toBeTruthy();
    expect(inspector.getByText(/policy-123/)).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows partial count labels when next_cursor is present and Unavailable when a KPI fails", async () => {
    renderPage(<ApplicationOverview />, {
      me: operator([
        { application_id: "alpha", role: "manager", content_read: true },
      ]),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "GET /applications/alpha/api-keys": {
          items: [apiKey()],
          next_cursor: "next-keys",
        },
        "GET /applications/alpha/webhooks": {
          items: [webhook()],
          next_cursor: null,
        },
        "GET /applications/alpha/users": {
          items: [userFixture(), userFixture({ id: "u-2" })],
          next_cursor: "next-users",
        },
        "GET /applications/alpha/channels": {
          items: [channel()],
          next_cursor: null,
        },
        "GET /applications/alpha/audit-events": {
          status: 500,
          body: { error: "DB down" },
        },
      },
    });
    expect(await screen.findByText("2+")).toBeTruthy();
    expect(screen.getByText(/2 active in first 2/i)).toBeTruthy();
    expect(
      await screen.findByText(strings.settings.kpiUnavailable),
    ).toBeTruthy();
    expect(screen.queryByText(strings.settings.kpiNoAudit)).toBeNull();
  });

  it("renders a real @kithwire/chat-react Quick Start snippet using the validated application id", async () => {
    renderPage(<ApplicationOverview />, {
      me: operator([
        { application_id: "alpha", role: "viewer", content_read: false },
      ]),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "GET /applications/alpha/users": { items: [], next_cursor: null },
        "GET /applications/alpha/channels": { items: [], next_cursor: null },
      },
    });
    expect(await screen.findByText("Alpha App")).toBeTruthy();
    const code = document.querySelector("pre code")?.textContent ?? "";
    expect(code).toContain('from "@kithwire/chat-react"');
    expect(code).toContain("createKithwireClient");
    expect(code).toContain("getToken:");
    expect(code).toContain("<KithwireChatProvider");
    expect(code).toContain("<KithwireChannel");
    expect(code).toContain(
      "/admin/v1/applications/alpha/users/:userId/session-tokens",
    );
    expect(code).not.toContain("wss://");
    expect(code).not.toContain("appId:");
  });

  it("preserves unsaved Settings and Policy edits when switching between tabs", async () => {
    const user = userEvent.setup();
    renderPage(<ApplicationOverview />, {
      me: operator([], true),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "GET /applications/alpha/policy": makePolicy("server_managed"),
        "GET /applications/alpha/api-keys": { items: [], next_cursor: null },
        "GET /applications/alpha/webhooks": { items: [], next_cursor: null },
        "GET /applications/alpha/users": { items: [], next_cursor: null },
        "GET /applications/alpha/channels": { items: [], next_cursor: null },
        "GET /applications/alpha/audit-events": {
          items: [],
          next_cursor: null,
        },
      },
    });

    await screen.findByText("Alpha App");
    await user.click(
      screen.getByRole("tab", { name: strings.settings.tabs.settings }),
    );
    const nameInput = (await screen.findByLabelText(
      strings.settings.name,
    )) as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, "Alpha Draft Name");

    await user.click(
      screen.getByRole("tab", { name: strings.settings.tabs.policy }),
    );
    const denySend = await screen.findByRole("checkbox", {
      name: `${strings.settings.deny} ${strings.settings.member} message.send`,
    });
    await user.click(denySend);
    expect(denySend.getAttribute("aria-checked")).toBe("true");

    // Switch to Overview, then back to Settings and Policy: both drafts stay intact!
    await user.click(
      screen.getByRole("tab", { name: strings.settings.tabs.overview }),
    );
    await user.click(
      screen.getByRole("tab", { name: strings.settings.tabs.settings }),
    );
    expect(
      (screen.getByLabelText(strings.settings.name) as HTMLInputElement).value,
    ).toBe("Alpha Draft Name");

    await user.click(
      screen.getByRole("tab", { name: strings.settings.tabs.policy }),
    );
    expect(
      screen
        .getByRole("checkbox", {
          name: `${strings.settings.deny} ${strings.settings.member} message.send`,
        })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("SettingsForm", () => {
  it("never flashes App A's unsaved draft when switching to cached App B, and tracks dirty/reset", async () => {
    const user = userEvent.setup();
    const { rerender, queryClient } = renderPage(
      <SettingsForm app="alpha" canWrite={true} />,
      {
        me: operator([], true),
        pathname: "/application/",
        search: { app: "alpha" },
        routes: {
          "GET /applications/alpha": makeApp("alpha"),
          "GET /applications/beta": makeApp("beta"),
        },
      },
    );
    // Pre-populate beta in cache to test synchronous switch between cached apps.
    queryClient.setQueryData(keys.application("beta"), makeApp("beta"));

    const nameInput = (await screen.findByLabelText(
      strings.settings.name,
    )) as HTMLInputElement;
    expect(nameInput.value).toBe("Alpha App");
    expect(
      screen
        .getByRole("button", { name: strings.common.save })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.clear(nameInput);
    await user.type(nameInput, "Alpha Unsaved Draft");
    expect(nameInput.value).toBe("Alpha Unsaved Draft");
    expect(screen.getByText(strings.common.unsavedChanges)).toBeTruthy();

    // Background refetch returning same server values must NOT clobber unsaved edits.
    act(() => {
      queryClient.setQueryData(keys.application("alpha"), makeApp("alpha"));
    });
    expect(nameInput.value).toBe("Alpha Unsaved Draft");

    // Reset restores the server draft.
    await user.click(
      screen.getByRole("button", { name: strings.common.reset }),
    );
    expect(nameInput.value).toBe("Alpha App");

    // Type again, then switch app prop to cached "beta": Beta MUST render immediately, never Alpha's draft.
    await user.clear(nameInput);
    await user.type(nameInput, "Alpha Stale");
    rerender(<SettingsForm app="beta" canWrite={true} />);
    expect(
      (screen.getByLabelText(strings.settings.name) as HTMLInputElement).value,
    ).toBe("Beta App");
    expect(screen.queryByDisplayValue("Alpha Stale")).toBeNull();
  });

  it("validates session_ttl_seconds <= session_max_ttl_seconds before saving", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<SettingsForm app="alpha" canWrite={true} />, {
      me: operator([], true),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "PATCH /applications/alpha": makeApp("alpha", {
          session_ttl_seconds: 1800,
        }),
      },
    });
    const ttlInput = await screen.findByLabelText(strings.settings.sessionTtl);
    await user.clear(ttlInput);
    await user.type(ttlInput, "90000");

    expect(screen.getByText(strings.settings.ttlExceedsMax)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: strings.common.save })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.clear(ttlInput);
    await user.type(ttlInput, "1800");
    await user.click(screen.getByRole("button", { name: strings.common.save }));

    await waitFor(() =>
      expect(
        api.requests.find(
          (req) => req.method === "PATCH" && req.path === "/applications/alpha",
        )?.body,
      ).toMatchObject({ session_ttl_seconds: 1800 }),
    );
  });

  it("enforces the gateway 2,592,000-second maximum Session lifetime and disables inputs while saving", async () => {
    const user = userEvent.setup();
    let resolvePatch = (_value: unknown) => {};
    renderPage(<SettingsForm app="alpha" canWrite={true} />, {
      me: operator([], true),
      pathname: "/application/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha": makeApp("alpha"),
        "PATCH /applications/alpha": () =>
          new Promise((resolve) => {
            resolvePatch = resolve;
          }),
      },
    });
    const maxInput = await screen.findByLabelText(
      strings.settings.sessionMaxTtl,
    );
    await user.clear(maxInput);
    await user.type(maxInput, "2592001");
    expect(screen.getByText(strings.settings.ttlExceedsLimit)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: strings.common.save })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.clear(maxInput);
    await user.type(maxInput, "2592000");
    await user.click(screen.getByRole("button", { name: strings.common.save }));

    // While save is in-flight, inputs are disabled so newer edits cannot be silently lost.
    await waitFor(() =>
      expect(
        screen.getByLabelText(strings.settings.name).hasAttribute("disabled"),
      ).toBe(true),
    );
    resolvePatch(makeApp("alpha", { session_max_ttl_seconds: 2592000 }));
    await waitFor(() =>
      expect(
        screen.getByLabelText(strings.settings.name).hasAttribute("disabled"),
      ).toBe(false),
    );
  });
});

describe("PolicyEditor", () => {
  it("tracks dirty state, resets cleanly, and isolates drafts across cached apps", async () => {
    const user = userEvent.setup();
    const { rerender, queryClient, api } = renderPage(
      <PolicyEditor app="alpha" canWrite={true} />,
      {
        me: operator([], true),
        pathname: "/application/",
        search: { app: "alpha" },
        routes: {
          "GET /applications/alpha/policy": makePolicy("server_managed"),
          "GET /applications/beta/policy": makePolicy("collaborative"),
          "PUT /applications/alpha/policy": makePolicy("server_managed"),
        },
      },
    );
    queryClient.setQueryData(keys.policy("beta"), makePolicy("collaborative"));

    const saveBtn = await screen.findByRole("button", {
      name: strings.settings.savePolicy,
    });
    expect(saveBtn.hasAttribute("disabled")).toBe(true);

    const box = screen.getByRole("checkbox", {
      name: `${strings.settings.deny} ${strings.settings.member} message.send`,
    });
    await user.click(box);
    expect(saveBtn.hasAttribute("disabled")).toBe(false);
    expect(screen.getByText(strings.common.unsavedChanges)).toBeTruthy();

    // Switching to cached beta must not leak alpha's edited checkbox or preset.
    rerender(<PolicyEditor app="beta" canWrite={true} />);
    const betaBox = within(screen.getByRole("table")).getByRole("checkbox", {
      name: `${strings.settings.deny} ${strings.settings.member} message.send`,
    });
    expect(betaBox.getAttribute("aria-checked")).toBe("false");

    // Back to alpha: Reset restores clean state, then a fresh edit saves.
    rerender(<PolicyEditor app="alpha" canWrite={true} />);
    await user.click(
      screen.getByRole("button", { name: strings.common.reset }),
    );
    expect(
      screen
        .getByRole("button", { name: strings.settings.savePolicy })
        .hasAttribute("disabled"),
    ).toBe(true);
    await user.click(
      screen.getByRole("checkbox", {
        name: `${strings.settings.deny} ${strings.settings.member} message.send`,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: strings.settings.savePolicy }),
    );
    await waitFor(() =>
      expect(
        api.requests.some(
          (req) =>
            req.method === "PUT" && req.path === "/applications/alpha/policy",
        ),
      ).toBe(true),
    );
  });
});
