import type { Channel, Participant } from "@kithwire/chat-core";
import { isHttpUrl } from "@kithwire/chat-core";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, vi } from "vitest";
import { CardRegistry } from "../../components/cards/CardRegistry";
import { builtinCardRenderers } from "../../components/cards/builtins";

const participant = (userId: string, isAgent: boolean): Participant => ({
  userId,
  role: "member",
  metadata: isAgent ? { agent: true } : {},
  joinedAt: "2026-10-03T00:00:00Z",
  isOnline: true,
  isAgent,
});
export const channel: Channel = {
  id: "ch1",
  type: "support",
  status: "active",
  participants: [
    participant("me", false),
    participant("bob", false),
    participant("agent", true),
  ],
  metadata: {},
  createdAt: "2026-10-03T00:00:00Z",
  updatedAt: "2026-10-03T00:00:00Z",
  unreadCount: 0,
};
export const registry = CardRegistry.fromMap(builtinCardRenderers);

/** Every URL the markup would load or navigate to. */
function urlsIn(html: string): string[] {
  const unescape = (value: string) =>
    value
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#x27;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">");
  return [
    ...html.matchAll(
      /\s(?:href|src|srcset|poster|action|formaction)="([^"]*)"/gi,
    ),
    ...html.matchAll(/url\(([^)]*)\)/gi),
  ].map((match) => unescape(match[1]!).replace(/^['"]|['"]$/g, ""));
}

const HARNESS_WARNINGS = [
  "react-test-renderer is deprecated",
  "Detected multiple renderers concurrently rendering the same context provider",
];

/**
 * Renders to markup, and once through React's reconciler, which alone
 * reports duplicate keys; collects React's development warnings from both.
 */
export function render(element: React.ReactElement) {
  const warnings: string[] = [];
  const spy = vi
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      const warning = args.map(String).join(" ");
      // The harness itself (two renderers in one test), not the code under test.
      if (!HARNESS_WARNINGS.some((noise) => warning.includes(noise)))
        warnings.push(warning);
    });
  try {
    const html = renderToStaticMarkup(element);
    let renderer: ReactTestRenderer | undefined;
    act(() => {
      renderer = create(element);
    });
    act(() => renderer?.unmount());
    return { html, warnings };
  } finally {
    spy.mockRestore();
  }
}

export function expectSafe({
  html,
  warnings,
}: {
  html: string;
  warnings: string[];
}) {
  expect(warnings).toEqual([]);
  for (const url of urlsIn(html)) expect(isHttpUrl(url), url).toBe(true);
}
