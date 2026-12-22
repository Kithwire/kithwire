import { describe, expect, it } from "vitest";
import {
  RECOVERY_JOURNAL_LIMIT,
  RecoveryJournal,
} from "../client/recovery-journal";
import type { CardActionEvent } from "../types/card";

const channelId = "channel";
const card = (messageId: number, at: string): CardActionEvent => ({
  channelId,
  messageId,
  action: "confirm",
  data: {},
  userId: "bob",
  at,
});
function recording() {
  const overflows: number[] = [];
  const journal = new RecoveryJournal(channelId, () => overflows.push(1));
  journal.start();
  return { journal, overflows };
}

describe("RecoveryJournal", () => {
  it("records nothing before an attempt starts or for other channels", () => {
    const journal = new RecoveryJournal(channelId, () => {});
    expect(journal.protect(channelId, 1)).toBe(false);
    journal.start();
    expect(journal.protect("other", 1)).toBe(false);
    expect(journal.refresh([], false).protectedIds).toEqual([]);
  });

  it("publishes the live mutations with the page and stops recording", () => {
    const { journal } = recording();
    journal.recordCard(card(1, "t1"));
    journal.recordCard(card(1, "t1"));
    journal.recordUpdate({
      id: 2,
      channelId,
      content: "edited",
      metadata: {},
      updatedAt: "t2",
    });
    journal.recordCard(card(3, "t3"));
    journal.recordDelete(channelId, 3);
    const refresh = journal.refresh([], true);
    expect(refresh).toEqual({
      channelId,
      messages: [],
      hasMore: true,
      protectedIds: [1, 2, 3],
      deletedIds: [3],
      updates: [
        {
          id: 2,
          channelId,
          content: "edited",
          metadata: {},
          updatedAt: "t2",
        },
      ],
      cardActions: [card(1, "t1")],
    });
    expect(journal.latest).toBe(true);
    expect(journal.protect(channelId, 4)).toBe(false);
  });

  it("drops earlier card deltas when a full update of the message arrives", () => {
    const { journal } = recording();
    journal.recordCard(card(1, "t1"));
    journal.recordUpdate({
      id: 1,
      channelId,
      content: "",
      metadata: { _actions: [] },
      updatedAt: "t2",
    });
    expect(journal.refresh([], false).cardActions).toEqual([]);
  });

  it("gives up the attempt once it would exceed its bound", () => {
    const { journal, overflows } = recording();
    for (let id = 1; id <= RECOVERY_JOURNAL_LIMIT; id++)
      expect(journal.protect(channelId, id)).toBe(true);
    expect(journal.protect(channelId, RECOVERY_JOURNAL_LIMIT + 1)).toBe(false);
    expect(overflows).toHaveLength(1);
    expect(journal.refresh([], false).protectedIds).toEqual([]);
  });

  it("is done once the page is published and the sync has finished", () => {
    const { journal } = recording();
    journal.refresh([], false);
    expect(journal.done).toBe(false);
    journal.synced = true;
    expect(journal.done).toBe(true);
  });
});
