import { useLocalization } from "../../localization/provider";
import React from "react";
import type { AgentRenderProps } from "../cards/agent-renderers";

/** Default `agent.reasoning` renderer: a collapsed disclosure of the reasoning text. */
export function ReasoningPanel({ metadata, streaming }: AgentRenderProps) {
  const strings = useLocalization();
  const reasoning = metadata.reasoning;
  if (!reasoning) return null;
  return (
    <details
      data-testid="reasoning-panel"
      className={"kithwire-message-content-reasoning-panel-1"}
    >
      <summary className={"kithwire-message-content-reasoning-panel-2"}>
        {streaming ? strings.REASONING_IN_PROGRESS : strings.REASONING_LABEL}
      </summary>
      <pre className={"kithwire-message-content-reasoning-panel-3"}>
        {reasoning}
      </pre>
    </details>
  );
}
