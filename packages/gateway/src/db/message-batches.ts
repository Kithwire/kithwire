import type { AttachmentRow } from "./attachments";
import type { MessagePage, SyncCursor } from "./message-queries";
import type {
  MessageBatch,
  MessageRow,
  MessageWithAttachments,
} from "./message-row";

export const DEFAULT_PAGE_SIZE = 50;
export const SYNC_BATCH_SIZE = 100;

const groupByMessageId = (
  attachments: ReadonlyArray<AttachmentRow>,
): ReadonlyMap<number, ReadonlyArray<AttachmentRow>> => {
  const grouped = new Map<number, Array<AttachmentRow>>();
  for (const attachment of attachments) {
    const existing = grouped.get(attachment.message_id);
    if (existing) existing.push(attachment);
    else grouped.set(attachment.message_id, [attachment]);
  }
  return grouped;
};

// A page of history from rows fetched with one extra: ascending, without the
// extra row, and whether there are more.
export const pageOf = (
  rows: ReadonlyArray<MessageRow>,
  limit: number,
  page: MessagePage,
) => {
  const hasMore = rows.length > limit;
  const visible = hasMore ? rows.slice(0, limit) : rows;
  // Before-cursor and latest pages are fetched newest first.
  const ascending =
    page.before || !page.after ? [...visible].reverse() : visible;
  return { rows: ascending, hasMore };
};

export const withAttachments = (
  rows: ReadonlyArray<MessageRow>,
  attachments: ReadonlyArray<AttachmentRow>,
): Array<MessageWithAttachments> => {
  const byMessage = groupByMessageId(attachments);
  return rows.map((row) => ({
    ...row,
    attachments: byMessage.get(row.id) ?? [],
  }));
};

// Each requested channel's sync batch from rows fetched with up to one extra
// per channel; undefined when a row belongs to a channel nobody asked for.
export const syncBatches = (
  cursors: ReadonlyArray<SyncCursor>,
  rows: ReadonlyArray<MessageWithAttachments>,
): Map<string, MessageBatch> | undefined => {
  const batches = new Map(
    cursors.map((cursor) => [
      cursor.channelId,
      { messages: [] as Array<MessageWithAttachments>, hasMore: false },
    ]),
  );
  for (const row of rows) {
    const batch = batches.get(row.channel_id);
    if (!batch) return undefined;
    if (batch.messages.length === SYNC_BATCH_SIZE) batch.hasMore = true;
    else batch.messages.push(row);
  }
  return batches;
};
