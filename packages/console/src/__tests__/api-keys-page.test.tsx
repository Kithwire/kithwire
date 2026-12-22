import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { ApiKeysPage } from "@/features/api-keys/api-keys-page";
import { ADMIN_ACTIONS } from "@/permissions";
import { strings } from "@/strings";
import { apiKey } from "./helpers/fixtures";
import { operator, renderPage } from "./helpers/render";

const SECRET = "kithwire_sk_FIRSTsecretFIRSTsecretFIRSTsecretFIRSTse";
const ROLLED = "kithwire_sk_ROLLEDsecretROLLEDsecretROLLEDsecretRO";
const manager = operator([
  { application_id: "sure", role: "manager", content_read: false },
]);

function renderKeys(me = manager, items = [apiKey()]) {
  return renderPage(<ApiKeysPage />, {
    me,
    pathname: "/api-keys/",
    search: { app: "sure" },
    routes: {
      "GET /applications/sure/api-keys": { items, next_cursor: null },
      "POST /applications/sure/api-keys": {
        ...apiKey({ id: "key-2", name: "worker" }),
        secret: SECRET,
      },
      "POST /applications/sure/api-keys/key-1/roll": {
        ...apiKey(),
        secret: ROLLED,
      },
    },
  });
}

/** Every mutation answer still cached, as text. */
const cachedMutations = (queryClient: QueryClient) =>
  JSON.stringify(
    queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state.data),
  );

const offeredGrants = (dialog: HTMLElement) =>
  within(dialog)
    .getAllByRole("checkbox")
    .map(
      (box) => box.closest("label")?.querySelector(".font-mono")?.textContent,
    );

describe("API keys page", () => {
  it("shows a viewer no keys and no key controls", async () => {
    const viewer = operator([
      { application_id: "sure", role: "viewer", content_read: true },
    ]);
    renderKeys(viewer);
    expect(await screen.findByText(strings.common.noAccess)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: strings.apiKeys.roll }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: strings.apiKeys.revoke }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: strings.apiKeys.create }),
    ).toBeNull();
    expect(screen.queryByText("backend")).toBeNull();
  });

  it("shows a manager each key with its prefix, grants and controls", async () => {
    const user = userEvent.setup();
    renderKeys();
    expect(await screen.findByText("backend")).toBeTruthy();
    expect(screen.getByText("kithwire_sk_abc…")).toBeTruthy();
    expect(screen.getByText("users.read")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: strings.common.edit }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole("button", {
        name: `${strings.common.moreActions} backend`,
      }),
    );
    expect(
      await screen.findByRole("menuitem", { name: strings.apiKeys.roll }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("menuitem", { name: strings.apiKeys.revoke }),
    ).toBeTruthy();
  });

  it("shows a created key's secret once, with a copy button and the warning", async () => {
    const user = userEvent.setup();
    renderKeys();
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.create }),
    );
    const form = screen.getByRole("dialog");
    await user.type(
      within(form).getByLabelText(strings.apiKeys.name),
      "worker",
    );
    await user.click(within(form).getByText("users.write"));
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );

    const reveal = await screen.findByRole("dialog");
    await waitFor(() =>
      expect(within(reveal).getByDisplayValue(SECRET)).toBeTruthy(),
    );
    expect(
      within(reveal).getByText(strings.apiKeys.secretWarning),
    ).toBeTruthy();
    expect(
      within(reveal).getByRole("button", { name: strings.common.copy }),
    ).toBeTruthy();

    await user.click(
      within(reveal).getByRole("button", { name: strings.apiKeys.secretDone }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByDisplayValue(SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);

    await user.click(
      screen.getByRole("button", { name: strings.apiKeys.create }),
    );
    expect(
      within(screen.getByRole("dialog")).queryByDisplayValue(SECRET),
    ).toBeNull();
  });

  it("rolls a key only after confirmation and shows the new secret once", async () => {
    const user = userEvent.setup();
    renderKeys();
    await user.click(
      await screen.findByRole("button", {
        name: `${strings.common.moreActions} backend`,
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: strings.apiKeys.roll }),
    );
    const confirm = screen.getByRole("dialog");
    expect(within(confirm).getByText(strings.apiKeys.rollBody)).toBeTruthy();
    expect(within(confirm).queryByDisplayValue(ROLLED)).toBeNull();

    await user.click(
      within(confirm).getByRole("button", { name: strings.apiKeys.roll }),
    );
    expect(await screen.findByDisplayValue(ROLLED)).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: strings.apiKeys.secretDone }),
    );
    await waitFor(() => expect(screen.queryByDisplayValue(ROLLED)).toBeNull());
  });

  it("offers a manager without content_read only the grants a manager holds", async () => {
    const user = userEvent.setup();
    renderKeys();
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.create }),
    );
    const offered = offeredGrants(screen.getByRole("dialog"));
    expect(offered).toContain("api_keys.manage");
    expect(offered).toContain("users.read");
    expect(offered).not.toContain("messages.read");
    expect(offered).not.toContain("sessions.issue");
  });

  it("offers the Deployment owner every grant, sessions.issue included", async () => {
    const user = userEvent.setup();
    renderKeys(operator([], true));
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.create }),
    );
    expect(offeredGrants(screen.getByRole("dialog"))).toEqual([
      ...ADMIN_ACTIONS,
    ]);
  });

  it("offers no edit, roll or revoke for a key holding grants the Operator does not", async () => {
    renderKeys(manager, [
      apiKey(),
      apiKey({
        id: "key-reader",
        name: "reader",
        grants: ["channels.read", "messages.read"],
      }),
    ]);
    const reader = (await screen.findByText("reader")).closest(
      "tr",
    ) as HTMLElement;
    for (const name of [
      strings.common.edit,
      strings.apiKeys.roll,
      strings.apiKeys.revoke,
    ])
      expect(within(reader).queryByRole("button", { name })).toBeNull();
    expect(
      within(reader).getByText(strings.apiKeys.beyondYourGrants),
    ).toBeTruthy();
    const backend = screen.getByText("backend").closest("tr") as HTMLElement;
    expect(
      within(backend).getByRole("button", {
        name: `${strings.common.moreActions} backend`,
      }),
    ).toBeTruthy();
  });

  it("keeps no created or rolled secret in the query client once shown", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderKeys();
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.create }),
    );
    const form = screen.getByRole("dialog");
    await user.type(within(form).getByLabelText(strings.apiKeys.name), "w");
    await user.click(within(form).getByText("users.write"));
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.secretDone }),
    );
    await user.click(
      screen.getByRole("button", {
        name: `${strings.common.moreActions} backend`,
      }),
    );
    await user.click(
      await screen.findByRole("menuitem", { name: strings.apiKeys.roll }),
    );
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: strings.apiKeys.roll,
      }),
    );
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.secretDone }),
    );
    await waitFor(() => {
      expect(cachedMutations(queryClient)).not.toContain(SECRET);
      expect(cachedMutations(queryClient)).not.toContain(ROLLED);
    });
  });

  it("never stores the secret in the mutation cache even while revealed, and ignores Escape until confirmed", async () => {
    const user = userEvent.setup();
    const { queryClient } = renderKeys();
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.create }),
    );
    const form = screen.getByRole("dialog");
    await user.type(within(form).getByLabelText(strings.apiKeys.name), "w");
    await user.click(within(form).getByText("users.write"));
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );
    expect(await screen.findByDisplayValue(SECRET)).toBeTruthy();
    // Secret never enters TanStack's mutation cache, even while displayed.
    expect(cachedMutations(queryClient)).not.toContain(SECRET);
    // Accidental Escape must not dismiss a one-time secret.
    await user.keyboard("{Escape}");
    expect(screen.getByDisplayValue(SECRET)).toBeTruthy();
    await user.click(
      screen.getByRole("button", { name: strings.apiKeys.secretDone }),
    );
    await waitFor(() => expect(screen.queryByDisplayValue(SECRET)).toBeNull());
  });

  it("enforces trimmed non-empty names in EditApiKeyDialog", async () => {
    const user = userEvent.setup();
    renderKeys();
    await user.click(
      await screen.findByRole("button", { name: strings.common.edit }),
    );
    const dialog = within(screen.getByRole("dialog"));
    const nameInput = dialog.getByLabelText(strings.apiKeys.name);
    await user.clear(nameInput);
    await user.type(nameInput, "   ");
    expect(dialog.getByText(strings.apiKeys.nameRequired)).toBeTruthy();
    expect(
      dialog
        .getByRole("button", { name: strings.common.save })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("rejects past expires_at timestamps in CreateApiKeyDialog instead of dropping them", async () => {
    const user = userEvent.setup();
    const { api } = renderKeys();
    await user.click(
      await screen.findByRole("button", { name: strings.apiKeys.create }),
    );
    const dialog = within(screen.getByRole("dialog"));
    await user.type(dialog.getByLabelText(strings.apiKeys.name), "expiring");
    await user.click(dialog.getByText("users.write"));
    await user.type(
      dialog.getByLabelText(strings.apiKeys.expires),
      "2020-01-01T00:00",
    );
    expect(dialog.getByText(strings.apiKeys.expiresInvalid)).toBeTruthy();
    expect(
      dialog
        .getByRole("button", { name: strings.common.create })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(
      api.requests.filter(
        (req) =>
          req.method === "POST" && req.path === "/applications/sure/api-keys",
      ),
    ).toHaveLength(0);
  });

  it("keeps the one-time secret dialog mounted when creating the first API key transitions the list from empty to populated", async () => {
    const user = userEvent.setup();
    let created = false;
    const firstKey = apiKey({ id: "key-first", name: "first-backend" });
    renderPage(<ApiKeysPage />, {
      me: manager,
      pathname: "/api-keys/",
      search: { app: "sure" },
      routes: {
        "GET /applications/sure/api-keys": () => ({
          items: created ? [firstKey] : [],
          next_cursor: null,
        }),
        "POST /applications/sure/api-keys": () => {
          created = true;
          return { ...firstKey, secret: SECRET };
        },
      },
    });

    // Empty state is rendered; click the empty-state CTA (the second Create button).
    expect(await screen.findByText(strings.apiKeys.empty)).toBeTruthy();
    const createButtons = screen.getAllByRole("button", {
      name: strings.apiKeys.create,
    });
    expect(createButtons.length).toBeGreaterThanOrEqual(2);
    await user.click(createButtons.at(-1)!);

    const form = screen.getByRole("dialog");
    await user.type(
      within(form).getByLabelText(strings.apiKeys.name),
      "first-backend",
    );
    await user.click(within(form).getByText("users.write"));
    await user.click(
      within(form).getByRole("button", { name: strings.common.create }),
    );

    // The list refetches from empty -> populated while the secret dialog stays visible.
    await waitFor(() => expect(screen.getByText("first-backend")).toBeTruthy());
    const reveal = screen.getByRole("dialog");
    expect(within(reveal).getByDisplayValue(SECRET)).toBeTruthy();

    await user.click(
      within(reveal).getByRole("button", { name: strings.apiKeys.secretDone }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});
