import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Application } from "@/api/types";
import { ApplicationsList } from "@/features/applications/applications-list";
import { CreateApplicationDialog } from "@/features/applications/create-application-dialog";
import { strings } from "@/strings";
import { navigation } from "./helpers/navigation";
import { operator, renderPage } from "./helpers/render";

const appFixture = (overrides: Partial<Application> = {}): Application => ({
  id: "sure",
  name: "Sure",
  session_ttl_seconds: 3600,
  session_max_ttl_seconds: 86400,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  ...overrides,
});

describe("ApplicationsList & CreateApplicationDialog", () => {
  it("lists Applications with copyable IDs for signed-in Operators", async () => {
    renderPage(<ApplicationsList />, {
      me: operator([
        { application_id: "sure", role: "viewer", content_read: false },
      ]),
      pathname: "/",
      routes: {
        "GET /applications": { items: [appFixture()], next_cursor: null },
      },
    });
    expect(await screen.findByText("Sure")).toBeTruthy();
    expect(screen.getByText("sure")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: strings.applications.create }),
    ).toBeNull();
  });

  it("shows emptyNoRole for a non-owner with no Applications", async () => {
    renderPage(<ApplicationsList />, {
      me: operator([]),
      pathname: "/",
      routes: {
        "GET /applications": { items: [], next_cursor: null },
      },
    });
    expect(
      await screen.findByText(strings.applications.emptyNoRole),
    ).toBeTruthy();
  });

  it("validates Application ID and creates an Application as owner", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<ApplicationsList />, {
      me: operator([], true),
      pathname: "/",
      routes: {
        "GET /applications": { items: [appFixture()], next_cursor: null },
        "POST /applications": appFixture({
          id: "billing-chat",
          name: "Billing Chat",
        }),
      },
    });
    await user.click(
      await screen.findByRole("button", { name: strings.applications.create }),
    );
    const dialog = within(screen.getByRole("dialog"));
    const idInput = dialog.getByLabelText(strings.applications.id);
    const nameInput = dialog.getByLabelText(strings.applications.name);

    await user.type(idInput, "INVALID ID");
    expect(dialog.getByText(strings.applications.invalidId)).toBeTruthy();
    expect(
      dialog
        .getByRole("button", { name: strings.common.create })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.clear(idInput);
    await user.type(idInput, "billing-chat");
    await user.type(nameInput, "  Billing Chat  ");
    await user.click(
      dialog.getByRole("button", { name: strings.common.create }),
    );

    await waitFor(() =>
      expect(navigation.current).toBe("/application/?app=billing-chat"),
    );
    const created = api.requests.find(
      (req) => req.method === "POST" && req.path === "/applications",
    );
    expect(created?.body).toEqual({
      id: "billing-chat",
      name: "Billing Chat",
    });
  });

  it("resets form inputs when reopening a controlled CreateApplicationDialog after cancel", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open create app
          </button>
          <CreateApplicationDialog
            open={open}
            onOpenChange={setOpen}
            hideTrigger
          />
        </>
      );
    }

    renderPage(<Harness />, {
      me: operator([], true),
      pathname: "/",
    });

    await user.click(screen.getByRole("button", { name: "Open create app" }));
    const first = within(screen.getByRole("dialog"));
    await user.type(first.getByLabelText(strings.applications.id), "stale-app");
    await user.type(first.getByLabelText(strings.applications.name), "Stale");
    await user.click(
      first.getByRole("button", { name: strings.common.cancel }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Open create app" }));
    const reopened = within(screen.getByRole("dialog"));
    expect(
      (reopened.getByLabelText(strings.applications.id) as HTMLInputElement)
        .value,
    ).toBe("");
    expect(
      (reopened.getByLabelText(strings.applications.name) as HTMLInputElement)
        .value,
    ).toBe("");
  });
});
