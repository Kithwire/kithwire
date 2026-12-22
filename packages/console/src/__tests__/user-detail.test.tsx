import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { RoleGrant, User } from "@/api/types";
import { UsersPage } from "@/features/users/users-page";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { operator, renderPage } from "./helpers/render";

const USER = "/applications/sure/users/agent-eve";
const agent = (overrides: Partial<User> = {}): User => ({
  application_id: "sure",
  id: "agent-eve",
  nickname: "Eve",
  profile_url: null,
  metadata: { agent: true },
  status: "active",
  rate_limit_multiplier: 1,
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-01T10:00:00Z",
  ...overrides,
});
const role = (name: RoleGrant["role"]): RoleGrant => ({
  application_id: "sure",
  role: name,
  content_read: false,
});

function renderUser(grant: RoleGrant, routes: Record<string, unknown> = {}) {
  return renderPage(<UsersPage />, {
    me: operator([grant]),
    pathname: "/users/",
    search: { app: "sure", id: "agent-eve" },
    routes: {
      [`GET ${USER}`]: agent({ rate_limit_multiplier: 4 }),
      [`GET ${USER}/sessions`]: { items: [], next_cursor: null },
      ...routes,
    },
  });
}

const multiplierField = () =>
  screen.findByLabelText(strings.users.rateLimitMultiplier);

describe("User detail rate limit", () => {
  it("shows a viewer or a moderator the multiplier without a way to change it", async () => {
    for (const name of ["viewer", "moderator"] as const) {
      const { unmount } = renderUser(role(name));
      const field = (await multiplierField()) as HTMLInputElement;
      expect(field.value).toBe("4");
      expect(field.readOnly).toBe(true);
      expect(
        screen.queryByRole("button", { name: strings.common.save }),
      ).toBeNull();
      unmount();
    }
  });

  it("lets a manager set the multiplier through the Admin API", async () => {
    const { api } = renderUser(role("manager"), {
      [`PUT ${USER}`]: agent({ rate_limit_multiplier: 10 }),
    });
    const field = await multiplierField();
    await userEvent.clear(field);
    await userEvent.type(field, "10");
    await userEvent.click(
      screen.getByRole("button", { name: strings.common.save }),
    );
    expect(await screen.findByText(strings.users.rateLimitSaved)).toBeTruthy();
    expect(
      api.requests.find((request) => request.method === "PUT")?.body,
    ).toEqual({ rate_limit_multiplier: 10 });
  });

  it("shows the gateway's refusal", async () => {
    renderUser(role("manager"), {
      [`PUT ${USER}`]: { status: 400, body: { error: "Invalid multiplier" } },
    });
    const field = await multiplierField();
    await userEvent.clear(field);
    await userEvent.type(field, "50");
    await userEvent.click(
      screen.getByRole("button", { name: strings.common.save }),
    );
    expect(await screen.findByText(/Invalid multiplier/)).toBeTruthy();
  });

  it("shows a viewer the server's value when it changes", async () => {
    const { queryClient } = renderUser(role("viewer"));
    const field = (await multiplierField()) as HTMLInputElement;
    expect(field.value).toBe("4");
    act(() => {
      queryClient.setQueryData(
        keys.user("sure", "agent-eve"),
        agent({ rate_limit_multiplier: 9 }),
      );
    });
    await waitFor(() => expect(field.value).toBe("9"));
  });

  it("drops an editor's unsaved value when the server's value changes", async () => {
    const { queryClient } = renderUser(role("manager"));
    const field = (await multiplierField()) as HTMLInputElement;
    // Without an edit the field follows the server.
    act(() => {
      queryClient.setQueryData(
        keys.user("sure", "agent-eve"),
        agent({ rate_limit_multiplier: 6 }),
      );
    });
    await waitFor(() => expect(field.value).toBe("6"));
    await userEvent.clear(field);
    await userEvent.type(field, "7");
    expect(field.value).toBe("7");
    act(() => {
      queryClient.setQueryData(
        keys.user("sure", "agent-eve"),
        agent({ rate_limit_multiplier: 9 }),
      );
    });
    await waitFor(() => expect(field.value).toBe("9"));
  });
});
