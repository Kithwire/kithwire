import type { ConnectionState } from "@kithwire/chat-core";
import { useLocalization } from "../../localization/provider";
import type { ChatStringSet } from "../../localization/types";

const STATE_TEXT: Record<
  Exclude<ConnectionState, "connected">,
  keyof Pick<
    ChatStringSet,
    | "CONNECTION_CONNECTING"
    | "CONNECTION_RECONNECTING"
    | "CONNECTION_DISCONNECTED"
    | "CONNECTION_UNAUTHORIZED"
  >
> = {
  connecting: "CONNECTION_CONNECTING",
  reconnecting: "CONNECTION_RECONNECTING",
  disconnected: "CONNECTION_DISCONNECTED",
  unauthorized: "CONNECTION_UNAUTHORIZED",
};

export function ConnectionStatus({
  state,
  className,
}: {
  state: ConnectionState;
  className?: string;
}) {
  const strings = useLocalization();
  if (state === "connected") return null;
  return (
    <div
      data-testid="connection-status"
      role="status"
      className={["kithwire-connection-status-1", className]
        .filter(Boolean)
        .join(" ")}
      data-state={state}
    >
      {strings[STATE_TEXT[state]]}
    </div>
  );
}
