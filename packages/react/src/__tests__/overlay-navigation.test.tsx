// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContextMenu } from "../components/ContextMenu";
import { Modal } from "../components/Modal";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the page locked when the earlier dialog closes first", async () => {
  const locked = () =>
    [document.body, document.documentElement].some((node) =>
      [node.style.overflow, node.style.overflowY].includes("hidden"),
    );
  const first = render(
    <Modal open onClose={() => {}}>
      A
    </Modal>,
  );
  const second = render(
    <Modal open onClose={() => {}}>
      B
    </Modal>,
  );
  await waitFor(() => expect(locked()).toBe(true));
  first.unmount();
  expect(locked()).toBe(true);
  second.unmount();
  await waitFor(() => expect(locked()).toBe(false));
});

it("focuses Close, contains Tab, dismisses on Escape and restores focus", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const trigger = document.createElement("button");
  document.body.append(trigger);
  trigger.focus();
  const modal = render(
    <Modal open onClose={close} label="Preview">
      <button type="button">Download</button>
    </Modal>,
  );
  const button = screen.getByRole("button", { name: "Close" });
  await waitFor(() => expect(document.activeElement).toBe(button));
  await user.tab();
  expect(document.activeElement?.textContent).toBe("Download");
  await user.tab();
  expect(document.activeElement).toBe(button);
  await user.keyboard("{Escape}");
  expect(close).toHaveBeenCalledOnce();
  modal.unmount();
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  trigger.remove();
});

it("navigates menu boundaries and activates the selected action by keyboard", async () => {
  const user = userEvent.setup();
  const close = vi.fn();
  const items = ["Copy", "Edit", "Reply"].map((label) => ({
    label,
    onClick: vi.fn(),
  }));
  render(
    <ContextMenu items={items} position={{ x: 80, y: 40 }} onClose={close} />,
  );
  const rows = await screen.findAllByRole("menuitem");
  await waitFor(() =>
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(
      true,
    ),
  );
  for (const [key, next] of [
    ["Home", 0],
    ["ArrowUp", 2],
    ["ArrowDown", 0],
    ["ArrowDown", 1],
    ["End", 2],
  ] as const) {
    await user.keyboard("{" + key + "}");
    await waitFor(() => expect(document.activeElement).toBe(rows[next]));
  }
  await user.keyboard("{Enter}");
  expect(items[2]?.onClick).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
