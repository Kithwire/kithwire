import Link from "next/link";
import type { Channel, ConnectionState } from "@kithwire/chat-core";
import { Avatar, KithwireIcon, useUserNames } from "@kithwire/chat-react";
import { findChannel } from "../../../seed";

export function ChatHeader({
  channelId,
  channel,
  connectionState,
}: {
  channelId: string;
  channel: Channel | null;
  connectionState: ConnectionState;
}) {
  const nameOf = useUserNames();
  const liveName = channel?.metadata["name"];
  const name =
    (typeof liveName === "string" && liveName.trim()
      ? liveName.trim()
      : findChannel(channelId)?.name) ?? "Channel";
  return (
    <header className="chat-header">
      <Link href="/" className="chat-back" aria-label="Back to channels">
        <KithwireIcon name="back" />
      </Link>
      <Avatar name={name} />
      <div className="chat-identity">
        <h2>{name}</h2>
        <div className="subtitle">
          {channel?.participants
            ?.map((p) => nameOf(p.userId) ?? "Someone")
            .join(", ") ?? "Channel"}
        </div>
      </div>
      <Link
        href={`/connected/${channelId}`}
        className="screen-switch"
        aria-label="Open with <KithwireChannel>"
        title="Open with <KithwireChannel>"
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16" />
        </svg>
        <span>Open with &lt;KithwireChannel&gt;</span>
      </Link>
      {connectionState === "connecting" && (
        <span role="status" className={`connection-pill ${connectionState}`}>
          Connecting…
        </span>
      )}
    </header>
  );
}
