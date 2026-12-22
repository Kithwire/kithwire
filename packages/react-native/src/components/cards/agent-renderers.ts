import {
  buildCardRenderProps,
  getStreamSnapshot,
  isStreamActivityItems,
  isStreamPlaceholder,
  type Message,
  type StreamActivityItem,
} from "@kithwire/chat-core";
import type { CardRegistry } from "./CardRegistry";
import type { CardRenderer, CardRenderProps } from "./types";

/** CardRegistry key that overrides the default reasoning panel. */
export const AGENT_REASONING_KEY = "agent.reasoning";
/** CardRegistry key that overrides the default activity list. */
export const AGENT_ACTIVITY_KEY = "agent.activity";

/** Reasoning and activity to render for an Agent message, live or persisted. */
export interface AgentExtras {
  reasoning?: string;
  activity?: StreamActivityItem[];
  /** True while the message is a live Stream placeholder. */
  streaming: boolean;
}

/**
 * Pick a product-registered renderer for `key` from the registry, falling back
 * to the SDK default. Pure so it can be unit-tested without rendering.
 */
export function resolveAgentRenderer(
  registry: CardRegistry | null | undefined,
  key: typeof AGENT_REASONING_KEY | typeof AGENT_ACTIVITY_KEY,
  defaultRenderer: CardRenderer,
): CardRenderer {
  return registry?.get(key) ?? defaultRenderer;
}

/**
 * Resolve what to show for an Agent message. A live placeholder reads from
 * `metadata.stream.{reasoning,activity}`; a persisted final Message reads the
 * folded `metadata.reasoning` / `metadata.activity`. Returns null unless the
 * sender is an Agent participant (`Participant.isAgent`) and there is
 * something to show; message metadata alone never makes a sender an Agent.
 */
export function resolveAgentExtras(
  message: Message,
  senderIsAgent: boolean,
): AgentExtras | null {
  if (!senderIsAgent) return null;
  const stream = getStreamSnapshot(message);
  const streaming =
    message.sendingStatus === "pending" && isStreamPlaceholder(message);

  const reasoningRaw = stream
    ? stream.reasoning
    : message.metadata["reasoning"];
  const reasoning =
    typeof reasoningRaw === "string" && reasoningRaw !== ""
      ? reasoningRaw
      : undefined;
  const activityRaw = stream ? stream.activity : message.metadata["activity"];
  const activity = isStreamActivityItems(activityRaw) ? activityRaw : undefined;

  if (!streaming && reasoning === undefined && activity === undefined) {
    return null;
  }
  return { reasoning, activity, streaming };
}

/**
 * Props handed to an `agent.reasoning` renderer: `content` is the reasoning
 * text. `card` supplies `onAction` / `actions` / `currentUserId`; without it
 * the props are built client-less and `onAction` rejects with `Not connected`.
 */
export function buildReasoningRenderProps(
  message: Message,
  reasoning: string,
  // Extras exist only for an Agent's message (`resolveAgentExtras`).
  card: CardRenderProps = buildCardRenderProps({
    message,
    customType: AGENT_REASONING_KEY,
    senderIsAgent: true,
  }),
): CardRenderProps {
  return {
    ...card,
    customType: AGENT_REASONING_KEY,
    metadata: { ...message.metadata, reasoning },
    content: reasoning,
  };
}

/** Props handed to an `agent.activity` renderer: `metadata.activity` holds the parsed items, `content` their JSON. */
export function buildActivityRenderProps(
  message: Message,
  activity: StreamActivityItem[],
  card: CardRenderProps = buildCardRenderProps({
    message,
    customType: AGENT_ACTIVITY_KEY,
    senderIsAgent: true,
  }),
): CardRenderProps {
  return {
    ...card,
    customType: AGENT_ACTIVITY_KEY,
    metadata: { ...message.metadata, activity },
    content: JSON.stringify(activity),
  };
}
