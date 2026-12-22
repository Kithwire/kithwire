export interface SendTotals {
  sent: number;
  /** Acked messages and Stream updates no error named. */
  accepted: number;
  /** Error frames by code. */
  rejected: Record<string, number>;
  timedOut: number;
}

export interface DeliveryTotals {
  /** Accepted sends × the recipients that were connected for the run. */
  expected: number;
  delivered: number;
  recoveredBySync: number;
  duplicates: number;
  coalesced: number;
  reordered: number;
  /** Missing messages at currently connected recipients, or owed final Stream snapshots at recipients connected throughout send → judgment. */
  lost: number;
  /** Missing messages at currently offline recipients (owed by sync), or ephemeral Stream finals whose recipients were offline during send → judgment. */
  undeliverable: number;
  unexpectedRecipients: number;
  deliveredAfterFailure: number;
  /** Deliveries no sender reported. */
  orphans: number;
  /** Deliveries that arrived after their entry was judged. */
  late: number;
}

export interface LedgerTotals {
  sends: Record<"normal" | "noisy", SendTotals>;
  deliveries: Record<"message" | "stream", DeliveryTotals>;
  lostSamples: Array<{ key: string; channelId: string; recipient: string }>;
}

export const emptySendTotals = (): SendTotals => ({
  sent: 0,
  accepted: 0,
  rejected: {},
  timedOut: 0,
});

export const emptyDeliveryTotals = (): DeliveryTotals => ({
  expected: 0,
  delivered: 0,
  recoveredBySync: 0,
  duplicates: 0,
  coalesced: 0,
  reordered: 0,
  lost: 0,
  undeliverable: 0,
  unexpectedRecipients: 0,
  deliveredAfterFailure: 0,
  orphans: 0,
  late: 0,
});

function subtractCounts(
  after: Record<string, number>,
  before: Record<string, number>,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(after).map(([key, value]) => [
      key,
      value - (before[key] ?? 0),
    ]),
  );
}

const subtractSends = (after: SendTotals, before: SendTotals): SendTotals => ({
  sent: after.sent - before.sent,
  accepted: after.accepted - before.accepted,
  rejected: subtractCounts(after.rejected, before.rejected),
  timedOut: after.timedOut - before.timedOut,
});

function subtractDeliveries(
  after: DeliveryTotals,
  before: DeliveryTotals,
): DeliveryTotals {
  const result = emptyDeliveryTotals();
  for (const key of Object.keys(result) as Array<keyof DeliveryTotals>)
    result[key] = after[key] - before[key];
  return result;
}

/** What was judged between two totals of the same ledger. */
export function diffTotals(
  after: LedgerTotals,
  before: LedgerTotals,
): LedgerTotals {
  return {
    sends: {
      normal: subtractSends(after.sends.normal, before.sends.normal),
      noisy: subtractSends(after.sends.noisy, before.sends.noisy),
    },
    deliveries: {
      message: subtractDeliveries(
        after.deliveries.message,
        before.deliveries.message,
      ),
      stream: subtractDeliveries(
        after.deliveries.stream,
        before.deliveries.stream,
      ),
    },
    lostSamples: after.lostSamples.slice(before.lostSamples.length),
  };
}
