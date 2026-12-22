import type { ReactNode } from "react";
import {
  buildCardRenderProps,
  getStreamSnapshot,
  isStreamActivityItem,
  type Message,
  type StreamActivityItem,
} from "@kithwire/chat-core";
import type { CardRegistry } from "./CardRegistry";
import type { CardRenderProps } from "./types";

/** Registry keys that override the default agent renderers. */
export const AGENT_REASONING_KEY = "agent.reasoning";
export const AGENT_ACTIVITY_KEY = "agent.activity";
export type AgentRendererKey =
  | typeof AGENT_REASONING_KEY
  | typeof AGENT_ACTIVITY_KEY;

/** Reasoning and activity for a Message, live (Stream) or final (persisted). */
export interface AgentExtras {
  reasoning?: string;
  activity?: StreamActivityItem[];
  /** True while the Message is still a Stream placeholder. */
  streaming: boolean;
}

/**
 * Props handed to `agent.reasoning` / `agent.activity` renderers. Extends
 * `CardRenderProps` so card renderers can be reused: `customType` is the
 * registry key, `metadata` is `{ reasoning?, activity?, streaming }`, and
 * `content` is the Message's text body.
 */
export interface AgentRenderProps extends CardRenderProps {
  metadata: AgentExtras & Record<string, unknown>;
  streaming: boolean;
}

export type AgentRenderer = (props: AgentRenderProps) => ReactNode;

/**
 * Pull reasoning/activity off a Message: from `metadata.stream` while live,
 * or from `metadata.reasoning` / `metadata.activity` on a persisted agent
 * Message (folded in by the adapter; see ). `null` unless the
 * sender is an Agent participant: message metadata alone never makes one.
 */
export function getAgentExtras(
  message: Message,
  senderIsAgent: boolean,
): AgentExtras | null {
  if (!senderIsAgent) return null;
  const stream = getStreamSnapshot(message);
  if (stream && message.id === 0) {
    return {
      reasoning: stream.reasoning,
      activity: stream.activity,
      streaming: true,
    };
  }
  const reasoning = message.metadata["reasoning"];
  const activity = message.metadata["activity"];
  const extras: AgentExtras = { streaming: false };
  if (typeof reasoning === "string" && reasoning.length > 0)
    extras.reasoning = reasoning;
  if (Array.isArray(activity) && activity.every(isStreamActivityItem))
    extras.activity = activity;
  if (extras.reasoning === undefined && extras.activity === undefined)
    return null;
  return extras;
}

/** Pick the registered renderer for `key`, or fall back to `fallback`. */
export function resolveAgentRenderer(
  registry: CardRegistry | null | undefined,
  key: AgentRendererKey,
  fallback: AgentRenderer,
): AgentRenderer {
  return registry?.get(key) ?? fallback;
}

/**
 * `card` supplies `onAction` / `actions` / `currentUserId`; without it the
 * props are built client-less and `onAction` rejects with `Not connected`.
 */
export function buildAgentRenderProps(
  message: Message,
  key: AgentRendererKey,
  extras: AgentExtras,
  // Extras exist only for an Agent's message (`getAgentExtras`).
  card: CardRenderProps = buildCardRenderProps({
    message,
    customType: key,
    senderIsAgent: true,
  }),
): AgentRenderProps {
  return {
    ...card,
    customType: key,
    metadata: { ...extras },
    content: message.content,
    streaming: extras.streaming,
  };
}
