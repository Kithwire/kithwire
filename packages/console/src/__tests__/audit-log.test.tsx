import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { AuditEvent } from "@/api/types";
import { AuditLog } from "@/features/audit/audit-log";
import { DeploymentAuditLog } from "@/features/audit/deployment-audit-log";
import { strings } from "@/strings";
import type { RecordedRequest } from "./helpers/fake-admin-api";
import { navigation } from "./helpers/navigation";
import { operator, renderPage } from "./helpers/render";

const makeEvent = (overrides: Partial<AuditEvent> = {}): AuditEvent => ({
  id: 101,
  at: "2026-10-03T10:00:00Z",
  application_id: "alpha",
  actor_type: "operator",
  actor_id: "op-1",
  action: "api_keys.manage",
  target: { key_id: "key-1", changed: ["name"] },
  decision: "allow",
  request_id: "req-abc",
  ...overrides,
});

describe("Application AuditLog", () => {
  it("shows emptyFiltered when filters match nothing, filters by decision, and inspects target JSON", async () => {
    const user = userEvent.setup();
    renderPage(<AuditLog />, {
      me: operator([], true),
      pathname: "/audit/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha/audit-events": (req: RecordedRequest) => {
          if (req.query.get("action") === "nonexistent.action") {
            return { items: [], next_cursor: null };
          }
          return {
            items: [
              makeEvent(),
              makeEvent({
                id: 102,
                action: "messages.read",
                decision: "deny",
                request_id: "req-deny",
              }),
            ],
            next_cursor: null,
          };
        },
      },
    });

    expect(await screen.findByText("api_keys.manage")).toBeTruthy();

    // Open Inspector dialog to view formatted JSON target & request ID.
    await user.click(
      screen.getByRole("button", {
        name: `${strings.audit.inspect} api_keys.manage`,
      }),
    );
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(strings.audit.detailsTitle)).toBeTruthy();
    expect(dialog.getByText(/key-1/)).toBeTruthy();
    expect(dialog.getByText("req-abc")).toBeTruthy();
    await user.keyboard("{Escape}");

    // Client-side decision filter shows only Denied rows.
    await user.click(
      screen.getByRole("combobox", { name: strings.audit.decision }),
    );
    await user.click(
      await screen.findByRole("option", { name: strings.audit.decisions.deny }),
    );
    await user.click(screen.getByRole("button", { name: strings.audit.apply }));
    const table = within(screen.getByRole("table"));
    expect(table.queryByText("api_keys.manage")).toBeNull();
    expect(table.getByText("messages.read")).toBeTruthy();

    // Active filter yielding empty result shows emptyFiltered + Clear filters.
    await user.type(
      screen.getByLabelText(strings.audit.action),
      "nonexistent.action",
    );
    await user.click(screen.getByRole("button", { name: strings.audit.apply }));
    expect(await screen.findByText(strings.audit.emptyFiltered)).toBeTruthy();
  });

  it("resets filters when switching Applications", async () => {
    const user = userEvent.setup();
    const { rerender } = renderPage(<AuditLog />, {
      me: operator([], true),
      pathname: "/audit/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha/audit-events": {
          items: [makeEvent()],
          next_cursor: null,
        },
        "GET /applications/beta/audit-events": {
          items: [
            makeEvent({
              id: 202,
              application_id: "beta",
              action: "policy.write",
            }),
          ],
          next_cursor: null,
        },
      },
    });

    await screen.findByText("api_keys.manage");
    const actionInput = screen.getByLabelText(
      strings.audit.action,
    ) as HTMLInputElement;
    await user.type(actionInput, "api_keys.manage");
    await user.click(screen.getByRole("button", { name: strings.audit.apply }));
    expect(actionInput.value).toBe("api_keys.manage");

    // Switch app to beta: keyed child resets filter form cleanly.
    navigation.reset("/audit/", { app: "beta" });
    rerender(<AuditLog />);

    expect(await screen.findByText("policy.write")).toBeTruthy();
    expect(
      (screen.getByLabelText(strings.audit.action) as HTMLInputElement).value,
    ).toBe("");
  });

  it("keeps Load more visible when client-side decision filter yields zero matches on page 1 and loads page 2", async () => {
    const user = userEvent.setup();
    renderPage(<AuditLog />, {
      me: operator([], true),
      pathname: "/audit/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha/audit-events": (req: RecordedRequest) => {
          if (req.query.get("cursor") === "page-2") {
            return {
              items: [
                makeEvent({
                  id: 202,
                  action: "messages.delete",
                  decision: "deny",
                  request_id: "req-p2-deny",
                }),
              ],
              next_cursor: null,
            };
          }
          return {
            items: [
              makeEvent({
                id: 201,
                action: "users.read",
                decision: "allow",
              }),
            ],
            next_cursor: "page-2",
          };
        },
      },
    });

    expect(await screen.findByText("users.read")).toBeTruthy();

    await user.click(
      screen.getByRole("combobox", { name: strings.audit.decision }),
    );
    await user.click(
      await screen.findByRole("option", { name: strings.audit.decisions.deny }),
    );
    await user.click(screen.getByRole("button", { name: strings.audit.apply }));

    expect(
      await screen.findByText(strings.audit.emptyLoadedPages),
    ).toBeTruthy();
    expect(screen.queryByText(strings.audit.emptyFiltered)).toBeNull();
    const loadMore = screen.getByRole("button", {
      name: strings.common.loadMore,
    });
    await user.click(loadMore);

    expect(await screen.findByText("messages.delete")).toBeTruthy();
  });

  it("syncs audit filters reactively on simulated browser Back/Forward navigation", async () => {
    renderPage(<AuditLog />, {
      me: operator([], true),
      pathname: "/audit/",
      search: { app: "alpha" },
      routes: {
        "GET /applications/alpha/audit-events": (req: RecordedRequest) =>
          req.query.get("action") === "policy.write"
            ? {
                items: [makeEvent({ id: 301, action: "policy.write" })],
                next_cursor: null,
              }
            : {
                items: [makeEvent({ id: 302, action: "api_keys.manage" })],
                next_cursor: null,
              },
      },
    });

    expect(await screen.findByText("api_keys.manage")).toBeTruthy();

    act(() => {
      navigation.navigate("/audit/", { app: "alpha", action: "policy.write" });
    });

    expect(await screen.findByText("policy.write")).toBeTruthy();
    expect(
      (screen.getByLabelText(strings.audit.action) as HTMLInputElement).value,
    ).toBe("policy.write");
  });

  it("also keeps Load more visible for DeploymentAuditLog when decision filter empties page 1", async () => {
    const user = userEvent.setup();
    renderPage(<DeploymentAuditLog />, {
      me: operator([], true),
      pathname: "/deployment-audit/",
      routes: {
        "GET /audit-events": (req: RecordedRequest) => {
          if (req.query.get("cursor") === "dep-2") {
            return {
              items: [
                makeEvent({
                  id: 402,
                  application_id: null,
                  action: "operators.manage",
                  decision: "deny",
                }),
              ],
              next_cursor: null,
            };
          }
          return {
            items: [
              makeEvent({
                id: 401,
                application_id: null,
                action: "applications.create",
                decision: "allow",
              }),
            ],
            next_cursor: "dep-2",
          };
        },
      },
    });

    expect(await screen.findByText("applications.create")).toBeTruthy();
    await user.click(
      screen.getByRole("combobox", { name: strings.audit.decision }),
    );
    await user.click(
      await screen.findByRole("option", { name: strings.audit.decisions.deny }),
    );
    await user.click(screen.getByRole("button", { name: strings.audit.apply }));

    expect(
      await screen.findByText(strings.audit.emptyLoadedPages),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: strings.common.loadMore }),
    );
    expect(await screen.findByText("operators.manage")).toBeTruthy();
  });
});
