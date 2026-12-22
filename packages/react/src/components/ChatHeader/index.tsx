import { useLocalization } from "../../localization/provider";
import type { Channel } from "@kithwire/chat-core";
import { Avatar } from "../Avatar";
import { KithwireIcon } from "../KithwireIcon";
import { AgentBadge } from "../AgentBadge";

interface Props {
  channel: Channel;
  onBackClick?: () => void;
  onHeaderActionClick?: () => void;
  className?: string;
}

export function ChatHeader({
  channel,
  onBackClick,
  onHeaderActionClick,
  className,
}: Props) {
  const strings = useLocalization();
  const hasAgent = channel.participants.some((p) => p.isAgent);
  const rawName = channel.metadata["name"];
  const title =
    typeof rawName === "string" && rawName.trim().length > 0
      ? rawName.trim()
      : strings.HEADER_TITLE(channel);
  return (
    <div
      data-testid="chat-header"
      className={["kithwire-chat-header-1", className]
        .filter(Boolean)
        .join(" ")}
    >
      {onBackClick && (
        <button
          type="button"
          onClick={onBackClick}
          data-testid="back-btn"
          aria-label={strings.BACK}
          className={"kithwire-chat-header-2"}
        >
          <KithwireIcon name="back" />
        </button>
      )}
      <Avatar name={title} />
      <div className="kithwire-header-identity">
        <strong data-testid="header-title" className={"kithwire-chat-header-3"}>
          {title}
        </strong>
        <span data-testid="header-participants">
          {strings.PARTICIPANT_COUNT(channel.participants.length)}
        </span>
        {hasAgent && <AgentBadge />}
      </div>
      {onHeaderActionClick && (
        <button
          type="button"
          onClick={onHeaderActionClick}
          data-testid="action-btn"
          aria-label={strings.CHANNEL_ACTIONS}
          className={"kithwire-chat-header-4"}
        >
          <KithwireIcon name="more" />
        </button>
      )}
    </div>
  );
}
