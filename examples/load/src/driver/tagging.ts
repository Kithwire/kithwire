import { STREAM_KINDS, type StreamKind } from "@kithwire/chat-core";
import type { Cohort } from "../plan";

/**
 * What a sender embeds so any receiver, in any worker, can attribute and time
 * a delivery: messages carry it in metadata, Stream snapshots as a text prefix,
 * and Stream refs encode the update so an error frame alone identifies it.
 */
export interface MessageTag {
  sentAt: number;
  cohort: Cohort;
}

export interface StreamTag {
  key: string;
  streamId: string;
  seq: number;
  sentAt: number;
}

export interface StreamRef extends StreamTag {
  channelId: string;
  streamKind: StreamKind;
}

export function messageMetadata(
  runId: string,
  tag: MessageTag,
): Record<string, unknown> {
  return { load_run: runId, load_ts: tag.sentAt, load_cohort: tag.cohort };
}

export function readMessageTag(
  runId: string,
  metadata: Record<string, unknown> | undefined,
): MessageTag | undefined {
  if (metadata?.["load_run"] !== runId) return undefined;
  const sentAt = metadata["load_ts"];
  const cohort = metadata["load_cohort"];
  if (typeof sentAt !== "number" || (cohort !== "normal" && cohort !== "noisy"))
    return undefined;
  return { sentAt, cohort };
}

export const streamKey = (streamId: string, seq: number) =>
  `${streamId}:${seq}`;

export function streamText(
  runId: string,
  streamId: string,
  seq: number,
  sentAt: number,
  filler: string,
): string {
  return `${runId}|${streamKey(streamId, seq)}|${sentAt}|${filler}`;
}

function snapshotTag(key: string, rawTime: string): StreamTag | undefined {
  const separator = key.lastIndexOf(":");
  const streamId = key.slice(0, separator);
  const seq = Number(key.slice(separator + 1));
  const sentAt = Number(rawTime);
  if (
    separator < 1 ||
    !Number.isSafeInteger(seq) ||
    seq < 1 ||
    !Number.isFinite(sentAt) ||
    sentAt < 0 ||
    rawTime.trim() === ""
  )
    return undefined;
  return { key, streamId, seq, sentAt };
}

export function readStreamTag(
  runId: string,
  text: string,
): StreamTag | undefined {
  const [run, key, sentAt] = text.split("|", 3);
  if (run !== runId || !key || !sentAt) return undefined;
  return snapshotTag(key, sentAt);
}

export const streamRef = (ref: StreamRef) =>
  `s|${ref.key}|${ref.channelId}|${ref.sentAt}|${ref.streamKind}`;

export function readStreamRef(ref: string): StreamRef | undefined {
  const [marker, key, channelId, sentAt, rawKind] = ref.split("|");
  if (marker !== "s" || !key || !channelId || !sentAt) return undefined;
  const streamKind = STREAM_KINDS.find((kind) => kind === rawKind);
  if (!streamKind) return undefined;
  const tag = snapshotTag(key, sentAt);
  return tag ? { ...tag, channelId, streamKind } : undefined;
}
