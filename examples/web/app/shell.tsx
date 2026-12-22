"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Avatar,
  useChannel,
  useKithwireChatContext,
} from "@kithwire/chat-react";
import { SEED, findUser } from "./seed";
import { type AppearanceSetting, useAppearance, useSignOut } from "./providers";

/**
 * App shell used by all authenticated routes. Provides a sidebar with
 * the current user + channel list and renders the route's content in
 * the main pane.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { currentUserId } = useKithwireChatContext();
  const signOut = useSignOut();
  const { appearance, setAppearance } = useAppearance();
  const pathname = usePathname();
  const user = findUser(currentUserId);
  // Channel links keep the screen in use: hooks (/chat) or <KithwireChannel>.
  const base = pathname.startsWith("/connected/") ? "/connected" : "/chat";
  const conversationOpen = /^\/(chat|connected)\//.test(pathname);

  return (
    <div className={`shell${conversationOpen ? " conversation-open" : ""}`}>
      <aside className="sidebar">
        <div className="sidebar-header">
          <Avatar className="avatar" name={user?.displayName ?? "?"} />
          <div>
            <div className="name">{user?.displayName ?? "Signed in"}</div>
            <div className="subtitle">Kithwire</div>
          </div>
        </div>

        <label className="sidebar-section appearance-section">
          Appearance
          <select
            className="appearance-select"
            aria-label="Appearance"
            value={appearance}
            onChange={(event) =>
              setAppearance(event.target.value as AppearanceSetting)
            }
          >
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <nav aria-label="Channels">
          <div className="sidebar-section">Channels</div>
          <ul className="channel-list">
            {SEED.channels.map((ch) => {
              const href = `${base}/${ch.id}`;
              const active = pathname === href;
              return (
                <li key={ch.id}>
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={`channel-item${active ? " active" : ""}`}
                  >
                    <Avatar className="channel-avatar" name={ch.name} />
                    <ChannelSummary id={ch.id} name={ch.name} />
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <button type="button" onClick={signOut}>
            Sign out
          </button>
        </div>
      </aside>

      <main>{children}</main>
    </div>
  );
}

function ChannelSummary({ id, name }: { id: string; name: string }) {
  // Sample-only: each row loads its own channel. Kithwire does not provide a
  // channel list; product teams should own channel listing and batch the
  // previews/unread counts in their own service instead of fetching per row.
  const { channel } = useChannel(id);
  const last = channel?.lastMessage;
  return (
    <span className="channel-summary">
      <span className="channel-name">{name}</span>
      {last && (
        <span className="channel-preview">
          {last.isDeleted
            ? "Message deleted"
            : last.content || last.attachments?.[0]?.fileName || "Attachment"}
        </span>
      )}
      <span className="channel-meta">
        {last && (
          <time dateTime={last.createdAt}>
            {new Date(last.createdAt).toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            })}
          </time>
        )}
        {!!channel?.unreadCount && (
          <span className="channel-unread">
            {channel.unreadCount}
            <span className="visually-hidden">
              {" "}
              unread {channel.unreadCount === 1 ? "message" : "messages"}
            </span>
          </span>
        )}
      </span>
    </span>
  );
}
