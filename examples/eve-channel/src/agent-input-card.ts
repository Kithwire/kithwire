import {
  MESSAGE_CONTENT_MAX,
  type SendMessageParams,
} from "@kithwire/chat-core";
import type { EveInputRequest } from "./types";
import { METADATA_BUDGET_BYTES } from "./budgets";
import { jsonByteLength, truncateTail } from "./text-cuts";

export const AGENT_INPUT_CUSTOM_TYPE = "agent.input";

/**
 * The Agent Input card for one Eve input request, inside the gateway caps: a
 * long prompt is shortened rather than letting the gateway refuse the card,
 * which would leave Eve waiting for an answer nobody can give.
 */
export function agentInputMessage(request: EveInputRequest): SendMessageParams {
  const metadataFor = (body: string) => ({
    agent: true,
    request_id: request.requestId,
    tool_call_id: request.action.callId,
    tool_name: request.action.toolName,
    kind: request.kind,
    allow_freeform: request.allowFreeform ?? false,
    // `title` / `body` / `actions` match the sample apps' action card,
    // so they render Agent Input without a dedicated component.
    title:
      request.kind === "tool-approval"
        ? `Approve ${request.action.toolName}?`
        : "Eve needs your input",
    body,
    actions: (request.options ?? []).map(({ id, label, style }) => ({
      id,
      label,
      ...(style ? { style } : {}),
    })),
  });
  let body = truncateTail(request.prompt, MESSAGE_CONTENT_MAX);
  while (jsonByteLength(metadataFor(body)) > METADATA_BUDGET_BYTES) {
    if (body === "")
      throw new Error(
        `Agent Input ${request.requestId}: its options alone exceed the metadata cap`,
      );
    const length = Array.from(body).length;
    body = length <= 1 ? "" : truncateTail(body, Math.floor(length * 0.8));
  }
  return {
    type: "custom",
    customType: AGENT_INPUT_CUSTOM_TYPE,
    // Fallback text for clients without a renderer for this card.
    content: truncateTail(request.prompt, MESSAGE_CONTENT_MAX),
    metadata: metadataFor(body),
  };
}
