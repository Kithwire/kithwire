import { randomBytes } from "node:crypto";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { Me, Webhook } from "@/api/types";
import { WebhooksPage } from "@/features/webhooks/webhooks-page";
import { strings } from "@/strings";
import { webhook, webhookDelivery } from "./helpers/fixtures";
import { operator, renderPage } from "./helpers/render";

// Generated: a literal secret may not be committed.
const SECRET = `whsec_${randomBytes(32).toString("base64url")}`;
const ROLLED = "whsec_ROLLEDsecretROLLEDsecretROLLEDsecretROLLED";
const text = strings.webhooks;

const manager = operator([
  { application_id: "sure", role: "manager", content_read: false },
]);
const contentManager = operator([
  { application_id: "sure", role: "manager", content_read: true },
]);

function renderWebhooks(
  me: Me = manager,
  items: Webhook[] = [webhook()],
  search: Record<string, string> = {},
  overrides: Record<string, unknown> = {},
) {
  return renderPage(<WebhooksPage />, {
    me,
    pathname: "/webhooks/",
    search: { app: "sure", ...search },
    routes: {
      "GET /applications/sure/webhooks": { items, next_cursor: null },
      "POST /applications/sure/webhooks": {
        ...webhook({ id: "wh-2", url: "https://agent.example.com/hook" }),
        secret: SECRET,
      },
      ...Object.fromEntries(
        items.flatMap((item) => [
          [`GET /applications/sure/webhooks/${item.id}`, item],
          [`PATCH /applications/sure/webhooks/${item.id}`, item],
        ]),
      ),
      "DELETE /applications/sure/webhooks/wh-1": { status: 204 },
      "POST /applications/sure/webhooks/wh-1/roll-secret": {
        ...webhook(),
        secret: ROLLED,
      },
      "GET /applications/sure/webhooks/wh-1/deliveries": {
        items: [
          webhookDelivery(),
          webhookDelivery({
            id: 2,
            event_id: "0d5f2f5e-8f0e-4b61-a1a5-0c1c6f0f6a22",
            event_type: "participant.joined",
            status: "dead",
            attempts: 12,
            response_status: 503,
            delivered_at: null,
          }),
          webhookDelivery({
            id: 3,
            event_id: "5b1f9a3c-52c7-4c7e-bb6a-93f5a0f7e633",
            status: "pending",
            attempts: 2,
            response_status: null,
            last_error: "timeout",
            next_attempt_at: "2026-10-02T10:05:00Z",
            delivered_at: null,
          }),
        ],
        next_cursor: null,
      },
      "POST /applications/sure/webhooks/wh-1/deliveries/2/redeliver":
        webhookDelivery({ id: 2, status: "pending", attempts: 0 }),
      ...overrides,
    },
  });
}

const sent = (
  api: ReturnType<typeof renderWebhooks>["api"],
  method: string,
  path: string,
) =>
  api.requests
    .filter((request) => request.method === method && request.path === path)
    .map((request) => request.body);

/** Every mutation answer still cached, as text. */
const cachedMutations = (queryClient: QueryClient) =>
  JSON.stringify(
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.data),
  );

const rowOf = (url: string) =>
  screen.getByText(url).closest("tr") as HTMLElement;

const openRowMenu = async (
  user: ReturnType<typeof userEvent.setup>,
  url = "https://hooks.example.com/kithwire",
) => {
  await user.click(
    await screen.findByRole("button", {
      name: `${strings.common.moreActions} ${url}`,
    }),
  );
};

describe("Webhooks page", () => {
  it("shows a moderator no endpoints and no endpoint controls", async () => {
    const moderator = operator([
      { application_id: "sure", role: "moderator", content_read: true },
    ]);
    const { api } = renderWebhooks(moderator);
    expect(await screen.findByText(strings.common.noAccess)).toBeTruthy();
    expect(screen.queryByRole("button", { name: text.create })).toBeNull();
    expect(screen.queryByText("https://hooks.example.com/kithwire")).toBeNull();
    expect(sent(api, "GET", "/applications/sure/webhooks")).toEqual([]);
  });

  it("shows a manager each endpoint with its events, content choice and state", async () => {
    const user = userEvent.setup();
    renderWebhooks(manager, [
      webhook({ events: ["message.new", "card.actioned"] }),
      webhook({
        id: "wh-off",
        url: "https://old.example.com/hook",
        description: "",
        enabled: false,
      }),
    ]);
    const row = within(
      (await screen.findByText("https://hooks.example.com/kithwire")).closest(
        "tr",
      ) as HTMLElement,
    );
    expect(row.getByText("push relay")).toBeTruthy();
    expect(row.getByText("message.new")).toBeTruthy();
    expect(row.getByText("card.actioned")).toBeTruthy();
    expect(row.getByText(text.routingOnly)).toBeTruthy();
    expect(row.getByText(text.enabled)).toBeTruthy();
    await openRowMenu(user, "https://hooks.example.com/kithwire");
    expect(
      await screen.findByRole("menuitem", { name: text.disable }),
    ).toBeTruthy();
    await user.keyboard("{Escape}");

    const off = within(rowOf("https://old.example.com/hook"));
    expect(off.getByText(text.disabled)).toBeTruthy();
    await openRowMenu(user, "https://old.example.com/hook");
    expect(
      await screen.findByRole("menuitem", { name: text.enable }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: text.disable })).toBeNull();
  });

  it("creates an endpoint and shows its signing secret once", async () => {
    const user = userEvent.setup();
    const { api, queryClient } = renderWebhooks();
    await user.click(await screen.findByRole("button", { name: text.create }));
    const form = screen.getByRole("dialog");
    await user.type(
      within(form).getByLabelText(text.url),
      "https://agent.example.com/hook",
    );
    await user.click(within(form).getByText("message.deleted"));
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );

    const reveal = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(reveal).getByDisplayValue(SECRET)).toBeTruthy(),
    );
    // On screen and nowhere else: not in the mutation cache while it shows.
    expect(cachedMutations(queryClient)).not.toContain(SECRET);
    expect(within(reveal).getByText(text.secretWarning)).toBeTruthy();
    expect(sent(api, "POST", "/applications/sure/webhooks")).toEqual([
      {
        url: "https://agent.example.com/hook",
        description: "",
        events: ["message.new", "message.deleted"],
      },
    ]);

    await user.click(
      within(reveal).getByRole("button", { name: text.secretDone }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.body.textContent).not.toContain(SECRET);
    await waitFor(() =>
      expect(cachedMutations(queryClient)).not.toContain(SECRET),
    );
  });

  it("does not create an endpoint with no event chosen", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks();
    await user.click(await screen.findByRole("button", { name: text.create }));
    const form = within(screen.getByRole("dialog"));
    await user.type(form.getByLabelText(text.url), "https://a.example.com/h");
    await user.click(form.getByText("message.new"));
    expect(form.getByText(text.eventsRequired)).toBeTruthy();
    expect(
      form
        .getByRole("button", { name: strings.common.create })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(sent(api, "POST", "/applications/sure/webhooks")).toEqual([]);
  });

  it("does not let a manager without Content read send content to an endpoint", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks();
    await user.click(await screen.findByRole("button", { name: text.create }));
    const form = within(screen.getByRole("dialog"));
    const content = form.getByRole("checkbox", { name: text.includeContent });
    expect(content.getAttribute("aria-disabled")).toBe("true");
    expect(form.getByText(text.includeContentDenied)).toBeTruthy();

    await user.type(form.getByLabelText(text.url), "https://a.example.com/h");
    await user.click(content);
    await user.click(form.getByRole("button", { name: strings.common.create }));
    await screen.findByDisplayValue(SECRET);
    const [body] = sent(api, "POST", "/applications/sure/webhooks");
    expect(body).not.toHaveProperty("include_content");
  });

  it("lets a manager with Content read choose to send content", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks(contentManager);
    await user.click(await screen.findByRole("button", { name: text.create }));
    const form = within(screen.getByRole("dialog"));
    expect(form.getByText(text.includeContentHint)).toBeTruthy();
    await user.type(form.getByLabelText(text.url), "https://a.example.com/h");
    await user.click(form.getByRole("checkbox", { name: text.includeContent }));
    await user.click(form.getByRole("button", { name: strings.common.create }));
    await screen.findByDisplayValue(SECRET);
    expect(sent(api, "POST", "/applications/sure/webhooks")).toEqual([
      {
        url: "https://a.example.com/h",
        description: "",
        events: ["message.new"],
        include_content: true,
      },
    ]);
  });

  it("offers only disable, roll and delete for a content endpoint to a manager without Content read", async () => {
    const user = userEvent.setup();
    renderWebhooks(manager, [
      webhook({ include_content: true }),
      webhook({
        id: "wh-held",
        url: "https://held.example.com/hook",
        include_content: true,
        enabled: false,
      }),
    ]);
    const row = within(
      (await screen.findByText("https://hooks.example.com/kithwire")).closest(
        "tr",
      ) as HTMLElement,
    );
    expect(row.getByText(text.contentIncluded)).toBeTruthy();
    expect(row.getByText(text.contentLocked)).toBeTruthy();
    await openRowMenu(user, "https://hooks.example.com/kithwire");
    expect(
      screen.queryByRole("menuitem", { name: strings.common.edit }),
    ).toBeNull();
    for (const name of [text.disable, text.roll, text.delete])
      expect(await screen.findByRole("menuitem", { name })).toBeTruthy();
    await user.keyboard("{Escape}");

    await openRowMenu(user, "https://held.example.com/hook");
    expect(screen.queryByRole("menuitem", { name: text.enable })).toBeNull();
    expect(
      screen.queryByRole("menuitem", { name: strings.common.edit }),
    ).toBeNull();
    expect(
      await screen.findByRole("menuitem", { name: text.delete }),
    ).toBeTruthy();
  });

  it("edits a content endpoint for a manager with Content read", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks(contentManager, [
      webhook({ include_content: true }),
    ]);
    await openRowMenu(user);
    await user.click(
      await screen.findByRole("menuitem", { name: strings.common.edit }),
    );
    const form = within(screen.getByRole("dialog"));
    await user.click(form.getByRole("checkbox", { name: text.includeContent }));
    await user.click(form.getByText("participant.left"));
    await user.click(form.getByRole("button", { name: strings.common.save }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(api, "PATCH", "/applications/sure/webhooks/wh-1")).toEqual([
      {
        url: "https://hooks.example.com/kithwire",
        description: "push relay",
        events: ["message.new", "participant.left"],
        include_content: false,
      },
    ]);
  });

  it("disables an endpoint only after confirmation and enables one at once", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks(manager, [
      webhook(),
      webhook({
        id: "wh-off",
        url: "https://old.example.com/h",
        enabled: false,
      }),
    ]);
    await openRowMenu(user, "https://hooks.example.com/kithwire");
    await user.click(
      await screen.findByRole("menuitem", { name: text.disable }),
    );
    const confirm = within(screen.getByRole("alertdialog"));
    expect(confirm.getByText(text.disableBody)).toBeTruthy();
    expect(sent(api, "PATCH", "/applications/sure/webhooks/wh-1")).toEqual([]);
    await user.click(confirm.getByRole("button", { name: text.disable }));
    await waitFor(() =>
      expect(sent(api, "PATCH", "/applications/sure/webhooks/wh-1")).toEqual([
        { enabled: false },
      ]),
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await openRowMenu(user, "https://old.example.com/h");
    await user.click(
      await screen.findByRole("menuitem", { name: text.enable }),
    );
    await waitFor(() =>
      expect(sent(api, "PATCH", "/applications/sure/webhooks/wh-off")).toEqual([
        { enabled: true },
      ]),
    );
  });

  it("rolls a secret only after confirmation and shows the new one once", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderWebhooks();
    await openRowMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: text.roll }));
    const confirm = screen.getByRole("dialog");
    expect(within(confirm).getByText(text.rollBody)).toBeTruthy();
    expect(within(confirm).queryByDisplayValue(ROLLED)).toBeNull();
    await user.click(within(confirm).getByRole("button", { name: text.roll }));
    expect(await screen.findByDisplayValue(ROLLED)).toBeTruthy();
    // On screen and nowhere else: not in the mutation cache while it shows.
    expect(cachedMutations(queryClient)).not.toContain(ROLLED);
    await user.click(screen.getByRole("button", { name: text.secretDone }));
    await waitFor(() => expect(screen.queryByDisplayValue(ROLLED)).toBeNull());
    await waitFor(() =>
      expect(cachedMutations(queryClient)).not.toContain(ROLLED),
    );
  });

  it("drops a rolled secret that arrives after the dialog was dismissed", async () => {
    const user = userEvent.setup();
    let answer = (_reply: unknown) => {};
    const { queryClient } = renderWebhooks(
      manager,
      [webhook()],
      {},
      {
        "POST /applications/sure/webhooks/wh-1/roll-secret": () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    );
    await openRowMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: text.roll }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: text.roll,
      }),
    );
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    await user.click(
      screen.getByRole("button", { name: strings.common.cancel }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    answer({ ...webhook(), secret: ROLLED });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    // Opening the dialog again asks; it does not show a secret nobody saw.
    await openRowMenu(user);
    await user.click(await screen.findByRole("menuitem", { name: text.roll }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(text.rollBody)).toBeTruthy();
    expect(screen.queryByDisplayValue(ROLLED)).toBeNull();
    expect(cachedMutations(queryClient)).not.toContain(ROLLED);
  });

  it("drops a created endpoint's secret that arrives after the dialog was dismissed", async () => {
    const user = userEvent.setup();
    let answer = (_reply: unknown) => {};
    const { queryClient } = renderWebhooks(
      manager,
      [webhook()],
      {},
      {
        "POST /applications/sure/webhooks": () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    );
    await user.click(await screen.findByRole("button", { name: text.create }));
    const form = screen.getByRole("dialog");
    await user.type(
      within(form).getByLabelText(text.url),
      "https://agent.example.com/hook",
    );
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );
    await waitFor(() => expect(queryClient.isMutating()).toBe(1));
    await user.click(
      within(form).getByRole("button", { name: strings.common.cancel }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    answer({ ...webhook({ id: "wh-2" }), secret: SECRET });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));

    await user.click(screen.getByRole("button", { name: text.create }));
    expect(
      within(screen.getByRole("dialog")).getByLabelText(text.url),
    ).toBeTruthy();
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    expect(cachedMutations(queryClient)).not.toContain(SECRET);
  });

  it("deletes an endpoint only after confirmation", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks();
    await openRowMenu(user);
    await user.click(
      await screen.findByRole("menuitem", { name: text.delete }),
    );
    expect(sent(api, "DELETE", "/applications/sure/webhooks/wh-1")).toEqual([]);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: text.delete,
      }),
    );
    await waitFor(() =>
      expect(
        sent(api, "DELETE", "/applications/sure/webhooks/wh-1"),
      ).toHaveLength(1),
    );
  });

  it("lists an endpoint's deliveries with status, attempts and last result", async () => {
    renderWebhooks(manager, [webhook()], { id: "wh-1" });
    expect(await screen.findByText(text.deliveries)).toBeTruthy();
    expect(screen.getByText("https://hooks.example.com/kithwire")).toBeTruthy();

    await screen.findByText("7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11");
    const delivered = within(rowOf("7b0c7a52-6d0e-4a61-9d0c-2f1f8a3b9c11"));
    expect(delivered.getByText(text.deliveryStatuses.delivered)).toBeTruthy();
    expect(delivered.getByText("HTTP 204")).toBeTruthy();

    const dead = within(rowOf("0d5f2f5e-8f0e-4b61-a1a5-0c1c6f0f6a22"));
    expect(dead.getByText("participant.joined")).toBeTruthy();
    expect(dead.getByText(text.deliveryStatuses.dead)).toBeTruthy();
    expect(dead.getByText("12")).toBeTruthy();
    expect(dead.getByText("HTTP 503")).toBeTruthy();

    const pending = within(rowOf("5b1f9a3c-52c7-4c7e-bb6a-93f5a0f7e633"));
    expect(pending.getByText(text.deliveryStatuses.pending)).toBeTruthy();
    expect(pending.getByText("timeout")).toBeTruthy();
  });

  it("isolates failed deliveries without redelivering an event", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks(manager, [webhook()], { id: "wh-1" });
    await screen.findByText("HTTP 204");
    await user.click(screen.getByRole("tab", { name: /Failed/ }));
    expect(screen.getByText("HTTP 503")).toBeTruthy();
    expect(screen.queryByText("HTTP 204")).toBeNull();
    expect(screen.queryByText("timeout")).toBeNull();
    expect(
      api.requests.some((request) => request.path.endsWith("/redeliver")),
    ).toBe(false);
  });
  it("redelivers one delivery after confirmation", async () => {
    const user = userEvent.setup();
    const { api } = renderWebhooks(manager, [webhook()], { id: "wh-1" });
    await screen.findByText("0d5f2f5e-8f0e-4b61-a1a5-0c1c6f0f6a22");
    await user.click(
      within(rowOf("0d5f2f5e-8f0e-4b61-a1a5-0c1c6f0f6a22")).getByRole(
        "button",
        { name: text.redeliver },
      ),
    );
    const confirm = within(screen.getByRole("alertdialog"));
    expect(confirm.getByText(text.redeliverBody)).toBeTruthy();
    await user.click(confirm.getByRole("button", { name: text.redeliver }));
    const path = "/applications/sure/webhooks/wh-1/deliveries/2/redeliver";
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === "POST" && request.path === path,
        ),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) =>
            request.path === "/applications/sure/webhooks/wh-1/deliveries",
        ).length,
      ).toBeGreaterThan(1),
    );
  });

  it("says so when the endpoint does not exist", async () => {
    renderWebhooks(manager, [webhook()], { id: "wh-gone" });
    expect(await screen.findByText(text.notFound)).toBeTruthy();
  });

  it("keeps the signing secret dialog mounted when creating the first endpoint transitions empty -> populated", async () => {
    const user = userEvent.setup();
    let created = false;
    const firstHook = webhook({
      id: "wh-first",
      url: "https://first.example.com/hook",
    });
    renderPage(<WebhooksPage />, {
      me: manager,
      pathname: "/webhooks/",
      search: { app: "sure" },
      routes: {
        "GET /applications/sure/webhooks": () => ({
          items: created ? [firstHook] : [],
          next_cursor: null,
        }),
        "POST /applications/sure/webhooks": () => {
          created = true;
          return { ...firstHook, secret: SECRET };
        },
      },
    });

    expect(await screen.findByText(text.empty)).toBeTruthy();
    const createButtons = screen.getAllByRole("button", { name: text.create });
    expect(createButtons.length).toBeGreaterThanOrEqual(2);
    await user.click(createButtons.at(-1)!);

    const form = screen.getByRole("dialog");
    await user.type(
      within(form).getByLabelText(text.url),
      "https://first.example.com/hook",
    );
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );

    // Table populates in the background while the signing secret reveal stays mounted.
    await waitFor(() =>
      expect(screen.getByText("https://first.example.com/hook")).toBeTruthy(),
    );
    const reveal = screen.getByRole("dialog");
    expect(within(reveal).getByDisplayValue(SECRET)).toBeTruthy();

    await user.click(
      within(reveal).getByRole("button", { name: text.secretDone }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("resets cancelled edits when reopening the controlled EditWebhookDialog", async () => {
    const user = userEvent.setup();
    renderWebhooks(manager, [
      webhook({
        url: "https://hooks.example.com/kithwire",
        description: "original description",
      }),
    ]);

    await openRowMenu(user);
    await user.click(
      await screen.findByRole("menuitem", { name: strings.common.edit }),
    );
    const firstDialog = within(screen.getByRole("dialog"));
    const urlInput = firstDialog.getByLabelText(text.url) as HTMLInputElement;
    const descInput = firstDialog.getByLabelText(
      text.description,
    ) as HTMLInputElement;
    await user.clear(urlInput);
    await user.type(urlInput, "https://dirty.example.com/nope");
    await user.clear(descInput);
    await user.type(descInput, "dirty description");
    await user.click(
      firstDialog.getByRole("button", { name: strings.common.cancel }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await openRowMenu(user);
    await user.click(
      await screen.findByRole("menuitem", { name: strings.common.edit }),
    );
    const reopened = within(screen.getByRole("dialog"));
    expect((reopened.getByLabelText(text.url) as HTMLInputElement).value).toBe(
      "https://hooks.example.com/kithwire",
    );
    expect(
      (reopened.getByLabelText(text.description) as HTMLInputElement).value,
    ).toBe("original description");
  });
});
