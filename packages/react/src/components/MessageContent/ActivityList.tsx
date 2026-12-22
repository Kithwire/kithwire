import { useLocalization } from "../../localization/provider";
import type { ChatStringSet } from "../../localization/types";
import { KithwireIcon, type KithwireIconName } from "../KithwireIcon";
import type { StreamActivityItem } from "@kithwire/chat-core";
import type { AgentRenderProps } from "../cards/agent-renderers";

const STATUS_ICON: Record<StreamActivityItem["status"], KithwireIconName> = {
  pending: "pending",
  running: "running",
  done: "check",
  error: "error",
};

const STATUS_LABEL: Record<
  StreamActivityItem["status"],
  keyof Pick<
    ChatStringSet,
    | "ACTIVITY_STATUS_PENDING"
    | "ACTIVITY_STATUS_RUNNING"
    | "ACTIVITY_STATUS_DONE"
    | "ACTIVITY_STATUS_ERROR"
  >
> = {
  pending: "ACTIVITY_STATUS_PENDING",
  running: "ACTIVITY_STATUS_RUNNING",
  done: "ACTIVITY_STATUS_DONE",
  error: "ACTIVITY_STATUS_ERROR",
};

/**
 * Default `agent.activity` renderer: one row per item with a distinct status
 * glyph and a localized status name, so status never relies on colour alone.
 * A fully completed list collapses into a native disclosure.
 */
export function ActivityList({ metadata }: AgentRenderProps) {
  const strings = useLocalization();
  const activity = metadata.activity;
  if (!activity || activity.length === 0) return null;
  const rows = (
    <ul
      data-testid="activity-list"
      className={"kithwire-message-content-activity-list-1"}
    >
      {activity.map((item, index) => (
        <li
          // An Agent may repeat an item id; position keeps keys unique.
          key={`${index}:${item.id}`}
          data-testid="activity-item"
          data-status={item.status}
          className={"kithwire-message-content-activity-list-2"}
        >
          <span
            role="img"
            aria-label={strings[STATUS_LABEL[item.status]]}
            className="kithwire-activity-status"
          >
            <KithwireIcon name={STATUS_ICON[item.status]} />
          </span>
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
  return activity.every((item) => item.status === "done") ? (
    <details
      data-testid="activity-disclosure"
      className="kithwire-activity-disclosure"
    >
      <summary>
        <KithwireIcon
          name="chevron"
          className="kithwire-activity-disclosure-icon"
        />
        {strings.ACTIVITY_COMPLETE(activity.length)}
      </summary>
      {rows}
    </details>
  ) : (
    rows
  );
}
