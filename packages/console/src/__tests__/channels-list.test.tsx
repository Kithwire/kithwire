import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { AddParticipantDialog } from "@/features/channels/add-participant-dialog";
import { ChannelSettings } from "@/features/channels/channel-settings";
import { ChannelsList } from "@/features/channels/channels-list";
import { strings } from "@/strings";
import type { RecordedRequest } from "./helpers/fake-admin-api";
import { channel as makeChannel, participant } from "./helpers/fixtures";
import { navigation } from "./helpers/navigation";
import { operator, renderPage } from "./helpers/render";

describe("ChannelsList", () => {
  it("searches loaded metadata and opens membership without reading messages", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<ChannelsList app="sure" />, {
      me: operator([
        { application_id: "sure", role: "viewer", content_read: false },
      ]),
      pathname: "/channels/",
      search: { app: "sure" },
      routes: {
        "GET /applications/sure/channels": {
          items: [
            makeChannel({ metadata: { name: "Summer plans" } }),
            makeChannel({ id: "c-2", metadata: { name: 42 } }),
          ],
          next_cursor: null,
        },
        "GET /applications/sure/channels/c-1/participants": {
          items: [
            participant(),
            participant({ user_id: "former", left_at: "2026-10-02T10:00:00Z" }),
          ],
          next_cursor: null,
        },
      },
    });
    await screen.findByText("c-2");
    const search = screen.getByRole("searchbox", {
      name: strings.channels.find,
    });
    await user.type(search, "summer");
    expect(screen.queryByText("c-2")).toBeNull();
    const row = screen.getByRole("button", { name: /Summer plans/ });
    await user.click(row);
    const panel = within(screen.getByRole("complementary"));
    expect(await panel.findByText("ann")).toBeTruthy();
    expect(panel.queryByText("former")).toBeNull();
    expect(
      panel
        .getByRole("link", { name: strings.channels.openDetails })
        .getAttribute("href"),
    ).toContain("id=c-1");
    expect(
      panel.queryByRole("link", { name: strings.channels.viewConversation }),
    ).toBeNull();
    expect(
      api.requests.some((request) => request.path.endsWith("/messages")),
    ).toBe(false);
    await user.click(panel.getByRole("button", { name: strings.common.close }));
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(screen.queryByText("c-2")).toBeNull();
    await user.clear(search);
    expect(screen.getByText("c-2")).toBeTruthy();
  });
  it("keeps status tabs in sync with the server query and requires explicit conversation navigation", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(<ChannelsList app="sure" />, {
      me: operator([], true),
      pathname: "/channels/",
      search: { app: "sure" },
      routes: {
        "GET /applications/sure/channels": (request: RecordedRequest) => ({
          items:
            request.query.get("status") === "ended"
              ? [makeChannel({ status: "ended" })]
              : [],
          next_cursor: null,
        }),
        "GET /applications/sure/channels/c-1/participants": {
          items: [],
          next_cursor: null,
        },
      },
    });
    await user.click(
      screen.getByRole("tab", { name: strings.channels.statuses.ended }),
    );
    await user.click(await screen.findByText("c-1"));
    expect(navigation.current).toContain("status=ended");
    const link = await screen.findByRole("link", {
      name: strings.channels.viewConversation,
    });
    expect(link.getAttribute("href")).toContain("conversation");
    expect(
      api.requests.some((request) => request.path.endsWith("/messages")),
    ).toBe(false);
  });
  it("syncs type filter to URL search params and displays emptyFiltered", async () => {
    const user = userEvent.setup();
    renderPage(<ChannelsList app="sure" />, {
      me: operator([
        { application_id: "sure", role: "viewer", content_read: false },
      ]),
      pathname: "/channels/",
      search: { app: "sure" },
      routes: {
        "GET /applications/sure/channels": (req: RecordedRequest) =>
          req.query.get("type") === "none"
            ? { items: [], next_cursor: null }
            : { items: [makeChannel()], next_cursor: null },
      },
    });
    expect(await screen.findByText("c-1")).toBeTruthy();

    await user.type(screen.getByLabelText(strings.channels.type), "none");
    await user.click(
      screen.getByRole("button", { name: strings.common.search }),
    );
    expect(
      await screen.findByText(strings.channels.emptyFiltered),
    ).toBeTruthy();
    expect(navigation.current).toBe("/channels/?app=sure&type=none");

    // Simulated browser Back restores unfiltered list and clears type input.
    act(() => {
      navigation.navigate("/channels/", { app: "sure" });
    });
    expect(await screen.findByText("c-1")).toBeTruthy();
    expect(
      (screen.getByLabelText(strings.channels.type) as HTMLInputElement).value,
    ).toBe("");
  });
});

describe("ChannelSettings", () => {
  it("requires confirmation before changing Channel status and shows a success toast", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(
      <ChannelSettings app="sure" channel={makeChannel()} canWrite={true} />,
      {
        me: operator([
          { application_id: "sure", role: "moderator", content_read: false },
        ]),
        pathname: "/channels/",
        search: { app: "sure", id: "c-1" },
        routes: {
          "PATCH /applications/sure/channels/c-1": makeChannel({
            status: "archived",
          }),
        },
      },
    );

    await user.click(
      screen.getByRole("combobox", { name: strings.channels.changeStatus }),
    );
    await user.click(
      await screen.findByRole("option", {
        name: strings.channels.statuses.archived,
      }),
    );

    const confirm = within(screen.getByRole("alertdialog"));
    expect(confirm.getByText(strings.channels.statusChangeTitle)).toBeTruthy();
    expect(api.requests.filter((req) => req.method === "PATCH")).toHaveLength(
      0,
    );

    await user.click(
      confirm.getByRole("button", { name: strings.common.confirm }),
    );
    await waitFor(() =>
      expect(api.requests.find((req) => req.method === "PATCH")?.body).toEqual({
        status: "archived",
      }),
    );
    expect(await screen.findByText(strings.channels.statusSaved)).toBeTruthy();
  });

  it("validates JSON metadata and saves valid JSON objects", async () => {
    const user = userEvent.setup();
    const { api } = renderPage(
      <ChannelSettings app="sure" channel={makeChannel()} canWrite={true} />,
      {
        me: operator([
          { application_id: "sure", role: "moderator", content_read: false },
        ]),
        pathname: "/channels/",
        search: { app: "sure", id: "c-1" },
        routes: {
          "PATCH /applications/sure/channels/c-1": makeChannel({
            metadata: { tier: "vip" },
          }),
        },
      },
    );

    await user.click(screen.getByRole("button", { name: strings.common.edit }));
    const editor = screen.getByLabelText(strings.channels.metadata);
    await user.clear(editor);
    await user.type(editor, "not-json");
    expect(screen.getByText(strings.channels.metadataInvalid)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: strings.common.save })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.clear(editor);
    await user.click(editor);
    await user.paste('{"tier":"vip"}');
    await user.click(screen.getByRole("button", { name: strings.common.save }));

    await waitFor(() =>
      expect(api.requests.find((req) => req.method === "PATCH")?.body).toEqual({
        metadata: { tier: "vip" },
      }),
    );
  });
});

describe("AddParticipantDialog", () => {
  it("enforces trimmed non-empty fields and resets error and inputs on reopen", async () => {
    const user = userEvent.setup();
    renderPage(<AddParticipantDialog app="sure" channelId="c-1" />, {
      me: operator([
        { application_id: "sure", role: "moderator", content_read: false },
      ]),
      pathname: "/channels/",
      search: { app: "sure", id: "c-1" },
      routes: {
        "POST /applications/sure/channels/c-1/participants": {
          status: 404,
          body: { error: "User not found" },
        },
      },
    });
    await user.click(
      screen.getByRole("button", { name: strings.channels.addParticipant }),
    );
    const dialog = within(screen.getByRole("dialog"));
    await user.type(dialog.getByLabelText(strings.channels.userId), "   ");
    await user.type(dialog.getByLabelText(strings.channels.role), "   ");
    expect(
      dialog
        .getByRole("button", { name: strings.channels.addParticipant })
        .hasAttribute("disabled"),
    ).toBe(true);

    await user.clear(dialog.getByLabelText(strings.channels.userId));
    await user.type(dialog.getByLabelText(strings.channels.userId), "ghost");
    await user.clear(dialog.getByLabelText(strings.channels.role));
    await user.type(dialog.getByLabelText(strings.channels.role), "member");
    await user.click(
      dialog.getByRole("button", { name: strings.channels.addParticipant }),
    );
    expect(await dialog.findByText("User not found")).toBeTruthy();

    await user.click(
      dialog.getByRole("button", { name: strings.common.cancel }),
    );
    await user.click(
      screen.getByRole("button", { name: strings.channels.addParticipant }),
    );
    const reopened = within(screen.getByRole("dialog"));
    expect(reopened.queryByText("User not found")).toBeNull();
    expect(
      (reopened.getByLabelText(strings.channels.userId) as HTMLInputElement)
        .value,
    ).toBe("");
  });
});
