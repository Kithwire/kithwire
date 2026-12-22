import { createElement } from "react";
import { buildCardRenderProps, type Message } from "@kithwire/chat-core";
import { useOptionalKithwireChatContext } from "../../providers/KithwireChatProvider";
import { useCardRegistry } from "../cards/card-registry-context";
import {
  AGENT_ACTIVITY_KEY,
  AGENT_REASONING_KEY,
  buildAgentRenderProps,
  getAgentExtras,
  resolveAgentRenderer,
} from "../cards/agent-renderers";
import { ActivityList } from "./ActivityList";
import { ReasoningPanel } from "./ReasoningPanel";

/** Reasoning and activity of an Agent's message, through registered or default renderers. */
export function AgentExtras({
  message,
  senderIsAgent,
}: {
  message: Message;
  senderIsAgent: boolean;
}) {
  const registry = useCardRegistry();
  const ctx = useOptionalKithwireChatContext();
  const extras = getAgentExtras(message, senderIsAgent);
  if (!extras) return null;
  const card = buildCardRenderProps({
    message,
    customType: AGENT_REASONING_KEY,
    client: ctx?.client,
    currentUserId: ctx?.currentUserId,
    senderIsAgent,
  });
  return (
    <>
      {extras.reasoning !== undefined &&
        createElement(
          resolveAgentRenderer(registry, AGENT_REASONING_KEY, ReasoningPanel),
          buildAgentRenderProps(message, AGENT_REASONING_KEY, extras, card),
        )}
      {extras.activity !== undefined &&
        createElement(
          resolveAgentRenderer(registry, AGENT_ACTIVITY_KEY, ActivityList),
          buildAgentRenderProps(message, AGENT_ACTIVITY_KEY, extras, card),
        )}
    </>
  );
}
