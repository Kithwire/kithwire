import {
  STREAM_ACTIVITY_ID_MAX,
  STREAM_ACTIVITY_MAX_ITEMS,
  STREAM_REASONING_MAX,
  type StreamActivityItem,
} from "@kithwire/chat-core";
import { LABEL_CAP, METADATA_BUDGET_BYTES } from "./budgets";
import {
  codePointLength,
  jsonByteLength,
  truncateHead,
  truncateTail,
} from "./text-cuts";

/** What one Eve turn has streamed into one channel so far. */
export interface TurnState {
  streamId: string;
  /** True once a frame went out for `streamId`, i.e. a placeholder exists. */
  streamed: boolean;
  text: string;
  /** Reasoning of the whole turn; folded into the final Message if configured. */
  reasoning: string;
  activity: StreamActivityItem[];
  failed: boolean;
}

export function newTurn(): TurnState {
  return {
    streamId: crypto.randomUUID(),
    streamed: false,
    text: "",
    reasoning: "",
    activity: [],
    failed: false,
  };
}

/** Add a step or update its status; the oldest steps fall off past the gateway's 20. */
export function upsertActivity(
  turn: TurnState,
  callId: string,
  status: StreamActivityItem["status"],
  label: string | undefined,
): void {
  const id = truncateTail(callId, STREAM_ACTIVITY_ID_MAX);
  const existing = turn.activity.find((item) => item.id === id);
  if (existing) {
    existing.status = status;
    return;
  }
  turn.activity.push({
    id,
    label: truncateTail(label ?? "step", LABEL_CAP),
    status,
    tool_call_id: id,
  });
  if (turn.activity.length > STREAM_ACTIVITY_MAX_ITEMS) {
    turn.activity.splice(0, turn.activity.length - STREAM_ACTIVITY_MAX_ITEMS);
  }
}

/**
 * `metadata.agent` / `activity` / `reasoning` is the persisted shape the SDK
 * renderers read. Only the turn's last Message carries the summary.
 */
export function finalMetadata(
  turn: TurnState,
  options: { foldSummary: boolean; persistReasoning: boolean },
): Record<string, unknown> {
  const metadata: Record<string, unknown> = { agent: true };
  if (!options.foldSummary) return metadata;
  if (turn.activity.length > 0) metadata["activity"] = turn.activity;
  if (options.persistReasoning && turn.reasoning !== "") {
    let reasoning = truncateHead(turn.reasoning, STREAM_REASONING_MAX);
    // Characters are not bytes; shrink until the metadata cap holds.
    while (
      codePointLength(reasoning) > 1 &&
      jsonByteLength({ ...metadata, reasoning }) > METADATA_BUDGET_BYTES
    ) {
      reasoning = truncateHead(
        reasoning,
        Math.floor(codePointLength(reasoning) * 0.8),
      );
    }
    metadata["reasoning"] = reasoning;
  }
  return metadata;
}
