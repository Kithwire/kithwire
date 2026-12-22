import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Application, AuditEvent, RoleGrant } from "@/api/types";
import { DeploymentAuditLog } from "@/features/audit/deployment-audit-log";
import { OperatorsPage } from "@/features/operators/operators-page";
import { strings } from "@/strings";
import type { RecordedRequest } from "./helpers/fake-admin-api";
import { operator, renderPage } from "./helpers/render";

const owner = operator([], true);
const manager = operator([
  { application_id: "sure", role: "manager", content_read: true },
]);

const application = (id: string): Application => ({
  id,
  name: id.toUpperCase(),
  session_ttl_seconds: 3600,
  session_max_ttl_seconds: 86400,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
});

const event = (overrides: Partial<AuditEvent> = {}): AuditEvent => ({
  id: 7,
  at: "2026-10-03T10:00:00Z",
  application_id: null,
  actor_type: "operator",
  actor_id: "op-1",
  action: "operators.create",
  target: { operator_id: "op-2" },
  decision: "allow",
  request_id: "r-1",
  ...overrides,
});

/** Two pages of Applications: `alpha` first, `beta` behind the cursor. */
const applications = (request: RecordedRequest) =>
  request.query.get("cursor") === "page-2"
    ? { items: [application("beta")], next_cursor: null }
    : { items: [application("alpha")], next_cursor: "page-2" };

describe("Operators", () => {
  it("reaches Applications past the first page when choosing an Operator's roles", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<OperatorsPage />, {
      me: owner,
      pathname: "/operators/",
      routes: {
        "GET /operators": { items: [], next_cursor: null },
        "GET /applications": applications,
        "POST /operators": (request: RecordedRequest) => {
          const body = request.body as { roles: RoleGrant[] };
          return {
            operator: { id: "op-2", roles: body.roles },
            set_password_url:
              "https://kithwire.example/console/set-password/#token=t",
          };
        },
      },
    });
    await user.click(
      await screen.findByRole("button", { name: strings.operators.invite }),
    );
    const dialog = screen.getByRole("dialog");
    expect(
      await within(dialog).findByLabelText(`${strings.operators.role} alpha`),
    ).toBeTruthy();
    expect(
      within(dialog).queryByLabelText(`${strings.operators.role} beta`),
    ).toBeNull();

    await user.click(
      within(dialog).getByRole("button", { name: strings.common.loadMore }),
    );
    await user.click(
      await within(dialog).findByRole("combobox", {
        name: `${strings.operators.role} beta`,
      }),
    );
    await user.click(
      await screen.findByRole("option", {
        name: strings.operators.roleNames.viewer,
      }),
    );
    await user.type(
      within(dialog).getByLabelText(strings.operators.email),
      "new@example.com",
    );
    await user.type(
      within(dialog).getByLabelText(strings.operators.name),
      "New",
    );
    await user.click(
      within(dialog).getByRole("button", { name: strings.operators.invite }),
    );
    expect(await screen.findByText(strings.operators.linkTitle)).toBeTruthy();
    const invite = api.requests.find(
      (request) => request.method === "POST" && request.path === "/operators",
    );
    expect(invite?.body).toMatchObject({
      roles: [{ application_id: "beta", role: "viewer", content_read: false }],
    });
  });

  it("confirms before issuing a ResetLinkButton token and voids existing links only on confirm", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<OperatorsPage />, {
      me: owner,
      pathname: "/operators/",
      routes: {
        "GET /operators": {
          items: [
            {
              id: "op-2",
              email: "alice@example.com",
              name: "Alice",
              is_owner: false,
              disabled_at: null,
              created_at: "2026-10-01T10:00:00Z",
              roles: [
                {
                  application_id: "alpha",
                  role: "viewer",
                  content_read: false,
                },
              ],
            },
          ],
          next_cursor: null,
        },
        "POST /operators/op-2/reset-link": {
          set_password_url:
            "https://kithwire.example/console/set-password/#token=fresh-link",
        },
      },
    });

    await user.click(
      await screen.findByRole("button", {
        name: `${strings.common.moreActions} alice@example.com`,
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", {
        name: strings.operators.resetLink,
      }),
    );

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(strings.operators.resetLinkTitle)).toBeTruthy();
    expect(dialog.getByText(strings.operators.resetLinkBody)).toBeTruthy();
    expect(
      api.requests.filter((req) => req.path === "/operators/op-2/reset-link"),
    ).toHaveLength(0);

    await user.click(
      dialog.getByRole("button", { name: strings.operators.resetLinkConfirm }),
    );
    expect(
      await screen.findByDisplayValue(
        "https://kithwire.example/console/set-password/#token=fresh-link",
      ),
    ).toBeTruthy();
    expect(
      api.requests.filter((req) => req.path === "/operators/op-2/reset-link"),
    ).toHaveLength(1);
  });
});

describe("Deployment audit log", () => {
  it("shows the Deployment owner the rows of no Application, without a Content-reads filter", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<DeploymentAuditLog />, {
      me: owner,
      pathname: "/deployment-audit/",
      routes: {
        "GET /audit-events": (request: RecordedRequest) =>
          request.query.get("actor_type") === "api_key"
            ? {
                items: [
                  event({ id: 8, actor_type: "api_key", decision: "deny" }),
                ],
                next_cursor: null,
              }
            : { items: [event()], next_cursor: null },
      },
    });
    expect(await screen.findByText("operators.create")).toBeTruthy();
    expect(screen.getByText(strings.audit.deploymentTitle)).toBeTruthy();
    expect(screen.queryByText(strings.audit.contentReadsOnly)).toBeNull();

    await user.click(
      screen.getByRole("combobox", { name: strings.audit.actorType }),
    );
    await user.click(
      await screen.findByRole("option", {
        name: strings.audit.actorTypes.api_key,
      }),
    );
    await user.click(screen.getByRole("button", { name: strings.audit.apply }));
    expect(
      await within(screen.getByRole("table")).findByText(
        strings.audit.decisions.deny,
      ),
    ).toBeTruthy();
    expect(
      api.requests
        .filter((request) => request.path === "/audit-events")
        .map((request) => request.query.get("actor_type")),
    ).toEqual([null, "api_key"]);
  });

  it("is refused to an Operator who is not the Deployment owner, without asking the gateway", async () => {
    const { api } = renderPage(<DeploymentAuditLog />, {
      me: manager,
      pathname: "/deployment-audit/",
      routes: { "GET /audit-events": { items: [event()], next_cursor: null } },
    });
    expect(await screen.findByText(strings.common.noAccess)).toBeTruthy();
    expect(screen.queryByText("operators.create")).toBeNull();
    expect(
      api.requests.filter((request) => request.path === "/audit-events"),
    ).toEqual([]);
  });
});
