import { useLocalization } from "../localization/provider";

/** Small text badge marking an Agent Participant; rendering only, never authorization. */
export function AgentBadge({ className }: { className?: string }) {
  const strings = useLocalization();
  return (
    <span
      data-testid="agent-badge"
      className={["kithwire-agent-badge-1", className]
        .filter(Boolean)
        .join(" ")}
    >
      {strings.AGENT_BADGE}
    </span>
  );
}
