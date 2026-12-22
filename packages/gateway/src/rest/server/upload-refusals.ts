import { Option, Schema } from "effect";
import {
  type CurrentReservation,
  MAX_UPLOAD_COPIES,
} from "../../db/upload-reservation-queries";
import { servedContentType } from "../../validation/upload-policy";
import { BadRequest, Conflict, NotFound } from "../api/rest-errors";
import type { MessageAttachments } from "../api/wire-schemas";

// One attachment as a file message names it.
export type AttachmentRequest = (typeof MessageAttachments.Type)[number];

// Who sends the file message, and to which Channel.
export interface UploadSender {
  readonly applicationId: string;
  readonly channelId: string;
  readonly userId: string;
}

// Why a message may not attach an upload, and what the sender is told. 400:
// the message is wrong whatever the upload's state. 404: no such upload of
// the sender's. 409: the upload's state does not allow it now.
const REFUSALS = {
  unknown: () => new NotFound({ error: "Upload not found" }),
  size_declared: () =>
    new BadRequest({ error: "Attachment size does not match its upload" }),
  name: () =>
    new BadRequest({
      error: "Attachment name does not match its upload's file type",
    }),
  attached: () =>
    new Conflict({ error: "Upload is already attached to a message" }),
  expired: () => new Conflict({ error: "Upload has expired" }),
  exhausted: () =>
    new Conflict({
      error: "Upload can no longer be attached; request a new upload",
    }),
  not_stored: () => new Conflict({ error: "Upload has no stored file" }),
  size_stored: () =>
    new Conflict({ error: "Stored file does not match its upload's size" }),
  changed: () =>
    new Conflict({
      error: "Upload changed while it was being attached; send it again",
    }),
} as const;

export type UploadRefusal = keyof typeof REFUSALS;

export class UploadRefused extends Schema.TaggedError<UploadRefused>()(
  "UploadRefused",
  {
    reason: Schema.Literals([
      "unknown",
      "size_declared",
      "name",
      "attached",
      "expired",
      "exhausted",
      "not_stored",
      "size_stored",
      "changed",
    ]),
  },
) {}

// The REST answer to a refused upload.
export const uploadRefusalAnswer = (refused: UploadRefused) =>
  REFUSALS[refused.reason]();

// Postgres spells the Channel's id in lowercase; a route may not.
const isSenders = (reserved: CurrentReservation, sender: UploadSender) =>
  reserved.application_id === sender.applicationId &&
  reserved.user_id === sender.userId &&
  reserved.channel_id === sender.channelId.toLowerCase();

// What the reservation itself says, before storage is asked. Another user's
// upload is answered like one nobody reserved: who uploaded what is not the
// sender's to learn.
export const reservationRefusal = (
  reservation: Option.Option<CurrentReservation>,
  sender: UploadSender,
  file: AttachmentRequest,
): UploadRefusal | undefined => {
  if (Option.isNone(reservation) || !isSenders(reservation.value, sender))
    return "unknown";
  const reserved = reservation.value;
  if (reserved.consumed_at !== null) return "attached";
  if (reserved.expired) return "expired";
  if (file.file_size !== undefined && file.file_size !== reserved.file_size)
    return "size_declared";
  // The name is shown beside the reserved type, so it must be of that type.
  if (servedContentType(file.file_name) !== reserved.mime_type) return "name";
  if (reserved.copies.length >= MAX_UPLOAD_COPIES) return "exhausted";
  return undefined;
};
