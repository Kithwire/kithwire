import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { AttachmentBody, RoleGrant } from "@/api/types";
import { ConversationView } from "@/features/conversation/conversation-view";
import { strings } from "@/strings";
import { message, participant } from "./helpers/fixtures";
import type { RecordedRequest } from "./helpers/fake-admin-api";
import { operator, renderPage } from "./helpers/render";

const MESSAGES = "/applications/sure/channels/c-1/messages";

function history(request: RecordedRequest) {
  return request.query.get("before") === "10"
    ? { messages: [message(4, "An older question")], has_more: false }
    : {
        messages: [
          message(10, "Latest answer"),
          message(11, "Thanks", { sender_id: "eve" }),
        ],
        has_more: true,
      };
}

function renderConversation(
  role: RoleGrant,
  routes: Record<string, unknown> = {},
) {
  return renderPage(<ConversationView />, {
    me: operator([role]),
    pathname: "/conversation/",
    search: { app: "sure", id: "c-1" },
    routes: {
      [`GET ${MESSAGES}`]: history,
      [`DELETE ${MESSAGES}/10`]: { status: 204 },
      "GET /applications/sure/channels/c-1/participants": {
        items: [
          participant(),
          participant({ user_id: "eve", metadata: { agent: true } }),
        ],
        next_cursor: null,
      },
      ...routes,
    },
  });
}

const reader: RoleGrant = {
  application_id: "sure",
  role: "viewer",
  content_read: true,
};

const attachment = (
  id: string,
  overrides: Partial<AttachmentBody> = {},
): AttachmentBody => ({
  id,
  message_id: 12,
  storage_key: `sure/c-1/${id}`,
  file_name: `${id}.png`,
  mime_type: "image/png",
  file_size: 2048,
  thumbnail_key: null,
  created_at: "2026-10-02T10:00:00Z",
  ...overrides,
});

const attachmentUrl = (id: string) =>
  `/applications/sure/channels/c-1/attachments/${id}/url`;

const contentReads = (requests: RecordedRequest[]) =>
  requests.filter((request) => request.path === MESSAGES);

describe("Conversation", () => {
  it("is hidden from an Operator without content_read, and reads no Messages", async () => {
    const { api } = renderConversation({
      application_id: "sure",
      role: "manager",
      content_read: false,
    });
    expect(await screen.findByText(strings.common.noAccess)).toBeTruthy();
    expect(screen.queryByText("Latest answer")).toBeNull();
    expect(screen.queryByText(strings.conversation.logged)).toBeNull();
    expect(contentReads(api.requests)).toEqual([]);
  });

  it("shows the Messages under the logged-access banner", async () => {
    renderConversation({
      application_id: "sure",
      role: "viewer",
      content_read: true,
    });
    expect(await screen.findByText("Latest answer")).toBeTruthy();
    expect(screen.getByText("Thanks")).toBeTruthy();
    expect(screen.getByText(strings.conversation.logged)).toBeTruthy();
  });

  it("gives a viewer with content_read no delete control", async () => {
    renderConversation({
      application_id: "sure",
      role: "viewer",
      content_read: true,
    });
    await screen.findByText("Latest answer");
    expect(
      screen.queryByRole("button", { name: strings.conversation.delete }),
    ).toBeNull();
  });

  it("pages older history with before alone: the gateway records the Content read", async () => {
    const user = userEvent.setup();
    const { api } = renderConversation(reader);
    await user.click(
      await screen.findByRole("button", {
        name: strings.conversation.olderAvailable,
      }),
    );
    expect(await screen.findByText("An older question")).toBeTruthy();
    expect(screen.getByText(strings.conversation.beginning)).toBeTruthy();
    expect(
      contentReads(api.requests).map((request) =>
        Object.fromEntries(request.query),
      ),
    ).toEqual([{ limit: "50" }, { before: "10", limit: "50" }]);
  });

  it("keeps the history when an older page fails, and retries only that page", async () => {
    const user = userEvent.setup();
    let olderAttempts = 0;
    const { api } = renderConversation(reader, {
      [`GET ${MESSAGES}`]: (request: RecordedRequest) => {
        if (request.query.get("before") !== "10") return history(request);
        olderAttempts += 1;
        return olderAttempts === 1
          ? { status: 500, body: { error: "History is unavailable" } }
          : history(request);
      },
    });
    await user.click(
      await screen.findByRole("button", {
        name: strings.conversation.olderAvailable,
      }),
    );
    const failure = await screen.findByRole("alert");
    expect(failure.textContent).toContain(strings.conversation.olderFailed);
    expect(failure.textContent).toContain("History is unavailable");
    expect(screen.getByText("Latest answer")).toBeTruthy();
    expect(screen.getByText("Thanks")).toBeTruthy();

    await user.click(
      within(failure).getByRole("button", { name: strings.common.retry }),
    );
    expect(await screen.findByText("An older question")).toBeTruthy();
    expect(screen.getByText("Latest answer")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      contentReads(api.requests).map((request) => request.query.get("before")),
    ).toEqual([null, "10", "10"]);
  });

  it("requests an attachment's URL only when it is opened, once, and shows an https image", async () => {
    const user = userEvent.setup();
    const { api } = renderConversation(reader, {
      [`GET ${MESSAGES}`]: {
        messages: [
          message(12, "Scan attached", {
            type: "file",
            attachments: [attachment("a-1")],
          }),
        ],
        has_more: false,
      },
      [`GET ${attachmentUrl("a-1")}`]: {
        url: "https://files.example/a-1.png?signature=s",
        expires_at: new Date(Date.now() + 300_000).toISOString(),
      },
    });
    const item = (await screen.findByText("a-1.png")).closest(
      "li",
    ) as HTMLElement;
    const urlRequests = () =>
      api.requests.filter((request) => request.path === attachmentUrl("a-1"));
    expect(urlRequests()).toEqual([]);

    await user.click(
      within(item).getByRole("button", { name: strings.conversation.open }),
    );
    const link = await within(item).findByRole("link", {
      name: strings.conversation.download,
    });
    expect(link.getAttribute("href")).toBe(
      "https://files.example/a-1.png?signature=s",
    );
    expect(
      within(item).getByRole("img", { name: "a-1.png" }).getAttribute("src"),
    ).toBe("https://files.example/a-1.png?signature=s");
    expect(urlRequests()).toHaveLength(1);
  });

  it("refuses an attachment URL that is not http(s)", async () => {
    const user = userEvent.setup();
    renderConversation(reader, {
      [`GET ${MESSAGES}`]: {
        messages: [
          message(12, "", {
            type: "file",
            attachments: [
              attachment("a-2", {
                file_name: "notes.pdf",
                mime_type: "application/pdf",
              }),
            ],
          }),
        ],
        has_more: false,
      },
      [`GET ${attachmentUrl("a-2")}`]: {
        url: "javascript:alert(1)",
        expires_at: "2026-10-02T10:05:00Z",
      },
    });
    const item = (await screen.findByText("notes.pdf")).closest(
      "li",
    ) as HTMLElement;
    await user.click(
      within(item).getByRole("button", { name: strings.conversation.open }),
    );
    expect(
      await within(item).findByText(strings.conversation.attachmentFailed),
    ).toBeTruthy();
    expect(within(item).queryByRole("link")).toBeNull();
    expect(item.innerHTML).not.toContain("javascript:");
  });

  it("lets a moderator delete a Message after confirming", async () => {
    const user = userEvent.setup();
    renderConversation({
      application_id: "sure",
      role: "moderator",
      content_read: true,
    });
    const row = (await screen.findByText("Latest answer")).closest(
      "li",
    ) as HTMLElement;
    await user.click(
      within(row).getByRole("button", { name: strings.conversation.delete }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: strings.conversation.delete,
      }),
    );
    await waitFor(() => expect(screen.queryByText("Latest answer")).toBeNull());
    expect(within(row).getByText(strings.conversation.deleted)).toBeTruthy();
    expect(screen.getByText("Thanks")).toBeTruthy();
  });

  it("shows expiry status on attachments, keeps presigned URLs out of mutation cache, and refreshes expired presigned links without reloading", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const { queryClient } = renderConversation(reader, {
      [`GET ${MESSAGES}`]: {
        messages: [
          message(12, "Scan attached", {
            type: "file",
            attachments: [attachment("a-exp")],
          }),
        ],
        has_more: false,
      },
      [`GET ${attachmentUrl("a-exp")}`]: () => {
        calls += 1;
        return calls === 1
          ? {
              url: "https://files.example/a-exp.png?sig=soon",
              expires_at: new Date(Date.now() + 60).toISOString(),
            }
          : {
              url: "https://files.example/a-exp.png?sig=fresh",
              expires_at: new Date(Date.now() + 300_000).toISOString(),
            };
      },
    });

    const item = (await screen.findByText("a-exp.png")).closest(
      "li",
    ) as HTMLElement;
    await user.click(
      within(item).getByRole("button", { name: strings.conversation.open }),
    );
    expect(
      await within(item).findByRole("link", {
        name: strings.conversation.download,
      }),
    ).toBeTruthy();

    // Presigned URL never enters TanStack's mutation cache.
    const cached = JSON.stringify(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.data),
    );
    expect(cached).not.toContain("sig=soon");

    // Exact deadline setTimeout flips the badge to Link expired without a 15s polling wait.
    expect(
      await within(item).findByText(strings.conversation.linkExpired),
    ).toBeTruthy();

    await user.click(
      within(item).getByRole("button", {
        name: strings.conversation.refreshLink,
      }),
    );
    const freshLink = await within(item).findByRole("link", {
      name: strings.conversation.download,
    });
    expect(freshLink.getAttribute("href")).toBe(
      "https://files.example/a-exp.png?sig=fresh",
    );
    const cachedAfterRefresh = JSON.stringify(
      queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state.data),
    );
    expect(cachedAfterRefresh).not.toContain("sig=fresh");
    expect(calls).toBe(2);
  });

  it("links sender_id to User detail when permitted and opens raw payload inspection", async () => {
    const user = userEvent.setup();
    renderConversation(reader);
    const senderLink = await screen.findByRole("link", { name: "eve" });
    expect(senderLink.getAttribute("href")).toBe("/users?app=sure&id=eve");

    await user.click(
      screen.getByRole("button", {
        name: `${strings.conversation.inspectMessage} #11`,
      }),
    );
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Message payload #11/)).toBeTruthy();
    expect(dialog.getByText(/"client_msg_id"/)).toBeTruthy();
  });
});
