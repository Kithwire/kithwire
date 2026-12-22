import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Me } from "@/api/types";
import { Sidebar } from "@/components/shell/sidebar";
import { strings } from "@/strings";
import type { RecordedRequest } from "./helpers/fake-admin-api";
import { navigation } from "./helpers/navigation";
import { operator, renderPage } from "./helpers/render";

function renderSidebar(me: Me) {
  return renderPage(<Sidebar me={me} />, {
    me,
    pathname: "/users/",
    search: { app: "sure" },
    routes: {
      "GET /applications": {
        items: [
          {
            id: "sure",
            name: "Sure",
            session_ttl_seconds: 1,
            session_max_ttl_seconds: 1,
            created_at: "",
            updated_at: "",
          },
        ],
        next_cursor: null,
      },
    },
  });
}

const link = (name: string) => screen.queryByRole("link", { name });

describe("Sidebar", () => {
  it("shows a viewer only the sections a viewer may read", async () => {
    renderSidebar(
      operator([
        { application_id: "sure", role: "viewer", content_read: true },
      ]),
    );
    expect(
      await screen.findByRole("link", { name: strings.nav.users }),
    ).toBeTruthy();
    expect(link(strings.nav.overview)).toBeTruthy();
    expect(link(strings.nav.channels)).toBeTruthy();
    expect(link(strings.nav.apiKeys)).toBeNull();
    expect(link(strings.nav.audit)).toBeNull();
    expect(link(strings.nav.operators)).toBeNull();
    expect(link(strings.nav.deploymentAudit)).toBeNull();
  });

  it("shows the Deployment owner every section, Operators and the deployment audit log", async () => {
    renderSidebar(operator([], true));
    expect(
      await screen.findByRole("link", { name: strings.nav.apiKeys }),
    ).toBeTruthy();
    expect(link(strings.nav.audit)).toBeTruthy();
    expect(link(strings.nav.operators)).toBeTruthy();
    expect(link(strings.nav.deploymentAudit)?.getAttribute("href")).toBe(
      "/deployment-audit",
    );
  });

  it("shows no Application sections on an Application the Operator holds no role on", async () => {
    renderSidebar(
      operator([
        { application_id: "other", role: "manager", content_read: true },
      ]),
    );
    expect(
      await screen.findByRole("link", { name: strings.nav.applications }),
    ).toBeTruthy();
    expect(link(strings.nav.overview)).toBeNull();
    expect(link(strings.nav.users)).toBeNull();
  });

  it("preserves the webhooks section when switching Applications", async () => {
    const user = userEvent.setup();
    const me = operator([], true);
    renderPage(<Sidebar me={me} />, {
      me,
      pathname: "/webhooks/",
      search: { app: "alpha" },
      routes: {
        "GET /applications": {
          items: [
            {
              id: "alpha",
              name: "Alpha",
              session_ttl_seconds: 1,
              session_max_ttl_seconds: 1,
              created_at: "",
              updated_at: "",
            },
            {
              id: "beta",
              name: "Beta",
              session_ttl_seconds: 1,
              session_max_ttl_seconds: 1,
              created_at: "",
              updated_at: "",
            },
          ],
          next_cursor: null,
        },
      },
    });
    const switcher = await screen.findByRole("combobox", {
      name: strings.nav.switchApplication,
    });
    await screen.findByText("Alpha");
    await user.click(switcher);
    await user.click(await screen.findByRole("option", { name: /Beta/ }));
    expect(navigation.current).toBe("/webhooks/?app=beta");
  });

  it("loads more Applications in ApplicationSwitcher via Enter without selecting a highlighted app", async () => {
    const user = userEvent.setup();
    const me = operator([], true);
    renderPage(<Sidebar me={me} />, {
      me,
      pathname: "/webhooks/",
      search: { app: "alpha" },
      routes: {
        "GET /applications": (req: RecordedRequest) =>
          req.query.get("cursor") === "next-apps"
            ? {
                items: [
                  {
                    id: "gamma",
                    name: "Gamma",
                    session_ttl_seconds: 1,
                    session_max_ttl_seconds: 1,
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
                    name: "Alpha",
                    session_ttl_seconds: 1,
                    session_max_ttl_seconds: 1,
                    created_at: "",
                    updated_at: "",
                  },
                ],
                next_cursor: "next-apps",
              },
      },
    });
    const switcher = await screen.findByRole("combobox", {
      name: strings.nav.switchApplication,
    });
    await screen.findByText("Alpha");
    await user.click(switcher);

    const loadMore = await screen.findByRole("button", {
      name: strings.common.loadMore,
    });
    loadMore.focus();
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("option", { name: /Gamma/ })).toBeTruthy();
    expect(navigation.current).toBeUndefined();
  });
});
