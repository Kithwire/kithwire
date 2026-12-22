import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { RoleGrant } from "@/api/types";
import { ChannelsPage } from "@/features/channels/channels-page";
import { strings } from "@/strings";
import { channel, participant } from "./helpers/fixtures";
import { operator, renderPage } from "./helpers/render";

const moderator: RoleGrant = {
  application_id: "sure",
  role: "moderator",
  content_read: false,
};
const CHANNEL = "/applications/sure/channels/c-1";
const rowOf = async (userId: string) =>
  (await screen.findByText(userId)).closest("tr") as HTMLElement;

function renderChannel(role: RoleGrant, routes: Record<string, unknown> = {}) {
  return renderPage(<ChannelsPage />, {
    me: operator([role]),
    pathname: "/channels/",
    search: { app: "sure", id: "c-1" },
    routes: {
      "GET /applications/sure/channels/c-1": channel(),
      "GET /applications/sure/channels/c-1/participants": {
        items: [
          participant(),
          participant({ user_id: "dr-bo", is_admin: true }),
        ],
        next_cursor: null,
      },
      ...routes,
    },
  });
}

describe("Channel detail", () => {
  it("shows a viewer the Channel and its Participants without any control", async () => {
    renderChannel({
      application_id: "sure",
      role: "viewer",
      content_read: false,
    });
    expect(await screen.findByText("dr-bo")).toBeTruthy();
    expect(screen.getByText(/follow-up/)).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: strings.channels.viewConversation }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: strings.channels.addParticipant }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: strings.common.remove }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: strings.channels.makeAdmin }),
    ).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: strings.channels.changeStatus }),
    ).toBeNull();
  });

  it("gives a moderator with content_read the conversation and moderation controls", async () => {
    renderChannel({
      application_id: "sure",
      role: "moderator",
      content_read: true,
    });
    expect(await screen.findByText("dr-bo")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: strings.channels.viewConversation }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: strings.channels.addParticipant }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: strings.common.remove }),
    ).toHaveLength(2);
    expect(
      screen.getByRole("button", { name: strings.channels.makeAdmin }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: strings.channels.removeAdmin }),
    ).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: strings.channels.changeStatus }),
    ).toBeTruthy();
  });

  it("hides the conversation from a moderator without content_read", async () => {
    renderChannel({
      application_id: "sure",
      role: "moderator",
      content_read: false,
    });
    expect(await screen.findByText("dr-bo")).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: strings.channels.viewConversation }),
    ).toBeNull();
  });

  it("shows a refused Channel-admin change next to its control", async () => {
    const user = userEvent.setup();
    renderChannel(moderator, {
      [`PUT ${CHANNEL}/admins/ann`]: {
        status: 403,
        body: { error: "Assigning Channel admins is refused" },
      },
    });
    const row = await rowOf("ann");
    await user.click(
      within(row).getByRole("button", { name: strings.channels.makeAdmin }),
    );
    expect((await within(row).findByRole("alert")).textContent).toBe(
      "Assigning Channel admins is refused",
    );
    expect(
      within(row).getByRole("button", { name: strings.channels.makeAdmin }),
    ).toBeTruthy();
  });

  it("forgets a refused removal when its dialog is closed and opened again", async () => {
    const user = userEvent.setup();
    renderChannel(moderator, {
      [`DELETE ${CHANNEL}/participants/ann`]: {
        status: 403,
        body: { error: "Removing Participants is refused" },
      },
    });
    const row = await rowOf("ann");
    const remove = within(row).getByRole("button", {
      name: strings.common.remove,
    });
    await user.click(remove);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: strings.common.remove,
      }),
    );
    expect(
      await within(screen.getByRole("alertdialog")).findByText(
        "Removing Participants is refused",
      ),
    ).toBeTruthy();
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: strings.common.cancel,
      }),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    await user.click(remove);
    expect(
      within(screen.getByRole("alertdialog")).queryByText(
        "Removing Participants is refused",
      ),
    ).toBeNull();
  });
});
