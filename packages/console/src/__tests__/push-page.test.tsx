import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Me, PushConfig } from "@/api/types";
import { PushPage } from "@/features/push/push-page";
import { strings } from "@/strings";
import { operator, renderPage } from "./helpers/render";

const text = strings.push;
const PATH = "/applications/sure/push";
const KEY_FILE = '{"type":"service_account","private_key":"KEEP-ME-SECRET"}';

const manager = operator([
  { application_id: "sure", role: "manager", content_read: false },
]);
const contentManager = operator([
  { application_id: "sure", role: "manager", content_read: true },
]);

const pushConfig = (overrides: Partial<PushConfig> = {}): PushConfig => ({
  project_id: "demo-project",
  client_email: "sender@demo-project.iam.gserviceaccount.com",
  enabled: true,
  include_content: false,
  updated_by: "operator:op-1",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  last_sent_at: null,
  last_error: null,
  last_error_at: null,
  ...overrides,
});

function renderPush(
  me: Me,
  config: PushConfig | null,
  overrides: Record<string, unknown> = {},
) {
  let current = config;
  const answer = () => ({ config: current, devices: 2 });
  return renderPage(<PushPage />, {
    me,
    pathname: "/push/",
    search: { app: "sure" },
    routes: {
      [`GET ${PATH}`]: answer,
      [`PUT ${PATH}`]: ({ body }: { body: Partial<PushConfig> }) => {
        const { service_account: _, ...changes } = body as Record<
          string,
          unknown
        >;
        current = { ...(current ?? pushConfig()), ...changes };
        return answer();
      },
      [`DELETE ${PATH}`]: () => {
        current = null;
        return { status: 204 };
      },
      ...overrides,
    },
  });
}

const sent = (
  api: ReturnType<typeof renderPush>["api"],
  method: string,
  path = PATH,
) =>
  api.requests
    .filter((request) => request.method === method && request.path === path)
    .map((request) => request.body);

describe("Push notifications page", () => {
  it("shows a moderator nothing", async () => {
    const moderator = operator([
      { application_id: "sure", role: "moderator", content_read: true },
    ]);
    const { api } = renderPush(moderator, pushConfig());
    expect(await screen.findByText(strings.common.noAccess)).toBeTruthy();
    expect(sent(api, "GET")).toEqual([]);
  });

  it("saves a pasted service account, then keeps it nowhere", async () => {
    const user = userEvent.setup();
    const { api, queryClient } = renderPush(manager, null);
    const field = await screen.findByLabelText(text.serviceAccount);
    const save = screen.getByRole("button", { name: text.save });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    await user.click(field);
    await user.paste(KEY_FILE);
    await user.click(save);

    expect(await screen.findByText("demo-project")).toBeTruthy();
    // An Operator without Content read does not ask for content.
    expect(sent(api, "PUT")).toEqual([{ service_account: KEY_FILE }]);
    expect(document.body.innerHTML).not.toContain("KEEP-ME-SECRET");
    const cached = JSON.stringify([
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.state),
      queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => mutation.state),
    ]);
    expect(cached).not.toContain("KEEP-ME-SECRET");
  });

  it("reads a chosen file, and refuses one too large to be a key", async () => {
    const user = userEvent.setup();
    const { api } = renderPush(contentManager, null);
    const file = await screen.findByLabelText(text.file);
    await user.upload(
      file,
      new File(["x".repeat(20_000)], "big.json", { type: "application/json" }),
    );
    expect(await screen.findByText(text.fileTooLarge)).toBeTruthy();
    await user.upload(
      file,
      new File([KEY_FILE], "key.json", { type: "application/json" }),
    );
    await waitFor(() =>
      expect(
        (screen.getByLabelText(text.serviceAccount) as HTMLTextAreaElement)
          .value,
      ).toBe(KEY_FILE),
    );
    expect(screen.queryByText(text.fileTooLarge)).toBeNull();
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: text.save }));
    await waitFor(() =>
      expect(sent(api, "PUT")).toEqual([
        { service_account: KEY_FILE, include_content: true },
      ]),
    );
  });

  it("shows what the gateway says is wrong with a file, and keeps it to be corrected", async () => {
    const user = userEvent.setup();
    renderPush(manager, null, {
      [`PUT ${PATH}`]: {
        status: 400,
        body: { error: "service_account is not valid JSON" },
      },
    });
    const field = await screen.findByLabelText(text.serviceAccount);
    await user.click(field);
    await user.paste("{");
    await user.click(screen.getByRole("button", { name: text.save }));
    expect(
      await screen.findByText("service_account is not valid JSON"),
    ).toBeTruthy();
    expect((field as HTMLTextAreaElement).value).toBe("{");
  });

  it("turns push off and on, and deletes the credentials only when confirmed", async () => {
    const user = userEvent.setup();
    const { api } = renderPush(manager, pushConfig());
    await user.click(await screen.findByRole("button", { name: text.disable }));
    await user.click(await screen.findByRole("button", { name: text.enable }));
    expect(
      await screen.findByRole("button", { name: text.disable }),
    ).toBeTruthy();
    expect(sent(api, "PUT")).toEqual([{ enabled: false }, { enabled: true }]);

    await user.click(screen.getByRole("button", { name: text.delete }));
    const dialog = await screen.findByRole("alertdialog");
    expect(sent(api, "DELETE")).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: text.delete }));
    expect(await screen.findByText(text.setUpTitle)).toBeTruthy();
  });

  it("leaves an Operator without Content read only the ways to stop content", async () => {
    const user = userEvent.setup();
    const { api } = renderPush(
      manager,
      pushConfig({ include_content: true, enabled: true }),
    );
    expect(await screen.findByText(text.contentLocked)).toBeTruthy();
    expect(screen.queryByRole("button", { name: text.replace })).toBeNull();
    await user.click(screen.getByRole("button", { name: text.stopContent }));
    expect(await screen.findByText(text.contentGeneric)).toBeTruthy();
    expect(sent(api, "PUT")).toEqual([{ include_content: false }]);
    expect(screen.queryByRole("button", { name: text.sendContent })).toBeNull();
    expect(screen.getByRole("button", { name: text.replace })).toBeTruthy();
  });

  it("says in words why the last push failed", async () => {
    renderPush(
      manager,
      pushConfig({
        last_error: "sender_mismatch",
        last_error_at: "2026-10-02T10:00:00Z",
      }),
    );
    expect(
      await screen.findByText(text.errors.sender_mismatch, { exact: false }),
    ).toBeTruthy();
  });

  it("tests a User's devices and shows each answer", async () => {
    const user = userEvent.setup();
    const { api } = renderPush(manager, pushConfig(), {
      [`POST ${PATH}/test`]: ({ body }: { body: { user_id: string } }) =>
        body.user_id === "nobody"
          ? { devices: [] }
          : {
              devices: [
                { platform: "ios", error: null },
                { platform: "android", error: "sender_mismatch" },
              ],
            },
    });
    const field = await screen.findByLabelText(text.testUser);
    await user.type(field, "alice");
    await user.click(screen.getByRole("button", { name: text.testSend }));
    expect(await screen.findByText(text.testAccepted)).toBeTruthy();
    expect(screen.getByText(text.errors.sender_mismatch)).toBeTruthy();
    expect(sent(api, "POST", `${PATH}/test`)).toEqual([{ user_id: "alice" }]);

    await user.clear(field);
    await user.type(field, "nobody");
    await user.click(screen.getByRole("button", { name: text.testSend }));
    expect(await screen.findByText(text.testNoDevices)).toBeTruthy();
  });
});
