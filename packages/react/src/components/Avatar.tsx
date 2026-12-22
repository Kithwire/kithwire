import type React from "react";
import { useEffect, useState } from "react";
import { isHttpUrl } from "@kithwire/chat-core";
import { AgentBadge } from "./AgentBadge";

export function Avatar({
  name,
  url,
  isAgent,
  showAgentBadge = true,
  className,
}: {
  name: string;
  url?: string;
  /** Pass `participant.isAgent` to style the initials and show the agent badge. */
  isAgent?: boolean;
  /** Set to false when the sender's name already includes the badge. */
  showAgentBadge?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [url]);

  const avatar =
    isHttpUrl(url) && !failed ? (
      <img
        className={["kithwire-avatar-1", className].filter(Boolean).join(" ")}
        onError={() => setFailed(true)}
        src={url}
        alt={name}
        data-testid="avatar"
      />
    ) : (
      <div
        className={["kithwire-avatar-2", className].filter(Boolean).join(" ")}
        data-testid="avatar"
        data-agent={isAgent || undefined}
        aria-hidden="true"
      >
        {name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => Array.from(part)[0])
          .join("")
          .toUpperCase()}
      </div>
    );
  if (!isAgent || !showAgentBadge) return avatar;
  return (
    <span className="kithwire-avatar-group">
      {avatar}
      <AgentBadge />
    </span>
  );
}
