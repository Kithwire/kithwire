import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Session } from "@/api/types";
import { UserSessions } from "@/features/users/user-sessions";
import { UsersList } from "@/features/users/users-list";
import { strings } from "@/strings";
import type { RecordedRequest } from "./helpers/fake-admin-api";
import { user as makeUser } from "./helpers/fixtures";
import { navigation } from "./helpers/navigation";
import { operator, renderPage } from "./helpers/render";

const makeSession = (overrides: Partial<Session> = {}): Session => ({
  id: "sess-1",
  application_id: "sure",
  user_id: "ann",
  issued_by: "key-1",
  created_at: "2026-10-01T10:00:00Z",
  expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  revoked_at: null,
  ...overrides,
});

describe("UsersList", () => {
  it("syncs search and status filters to URL search params and clears them", async () => {
    const user = userEvent.setup();
    renderPage(<UsersList app="sure" />, {
      me: operator([
        { application_id: "sure", role: "viewer", content_read: false },
      ]),
      pathname: "/users/",
      search: { app: "sure" },
      routes: {
        "GET /applications/sure/users": (req: RecordedRequest) => {
          if (req.query.get("q") === "missing") {
            return { items: [], next_cursor: null };
          }
          return { items: [makeUser()], next_cursor: null };
        },
      },
    });
    expect(await screen.findByText("ann")).toBeTruthy();

    await user.type(screen.getByLabelText(strings.users.search), "missing");
    await user.click(
      screen.getByRole("button", { name: strings.common.search }),
    );

    expect(await screen.findByText(strings.users.emptyFiltered)).toBeTruthy();
    expect(navigation.current).toBe("/users/?app=sure&q=missing");

    await user.click(
      screen.getAllByRole("button", { name: strings.common.clearFilters })[0]!,
    );
    expect(await screen.findByText("ann")).toBeTruthy();
    expect(navigation.current).toBe("/users/?app=sure");

    // Simulated browser Back/Forward updates URL params and syncs filters & input.
    act(() => {
      navigation.navigate("/users/", { app: "sure", q: "missing" });
    });
    expect(await screen.findByText(strings.users.emptyFiltered)).toBeTruthy();
    expect(
      (screen.getByLabelText(strings.users.search) as HTMLInputElement).value,
    ).toBe("missing");
  });
});

describe("UserSessions", () => {
  it("revokes one Session and all Sessions after confirmation", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(
      <UserSessions app="sure" userId="ann" canRevoke={true} />,
      {
        me: operator([
          { application_id: "sure", role: "moderator", content_read: false },
        ]),
        pathname: "/users/",
        search: { app: "sure", id: "ann" },
        routes: {
          "GET /applications/sure/users/ann/sessions": {
            items: [
              makeSession(),
              makeSession({
                id: "sess-old",
                revoked_at: "2026-10-02T10:00:00Z",
              }),
            ],
            next_cursor: null,
          },
          "DELETE /applications/sure/sessions/sess-1": { status: 204 },
          "POST /applications/sure/users/ann/session-tokens/revoke": {
            ok: true,
          },
        },
      },
    );
    expect(await screen.findByText("sess-1")).toBeTruthy();
    expect(screen.getByText("sess-old")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: strings.users.revoke }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: strings.users.revoke,
      }),
    );
    await waitFor(() =>
      expect(
        api.requests.some(
          (req) =>
            req.method === "DELETE" &&
            req.path === "/applications/sure/sessions/sess-1",
        ),
      ).toBe(true),
    );

    await user.click(
      screen.getByRole("button", { name: strings.users.revokeAll }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: strings.users.revokeAll,
      }),
    );
    await waitFor(() =>
      expect(
        api.requests.some(
          (req) =>
            req.method === "POST" &&
            req.path === "/applications/sure/users/ann/session-tokens/revoke",
        ),
      ).toBe(true),
    );
  });
});
