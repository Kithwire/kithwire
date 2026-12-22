import { isUuid } from "../auth/identifiers";

// Postgres spells a channel id in lowercase whatever a route was called
// with, so keys do too: one Channel has one folder.
const channelFiles = (applicationId: string, channelId: string) =>
  `apps/${applicationId}/channels/${channelId.toLowerCase()}/files/`;

// Everything a presigned PUT may write lies under this prefix, and nothing a
// download is signed for does: a bucket lifecycle rule or policy can tell the
// two apart by it.
export const UPLOAD_PREFIX = "uploads/";

// Where a message's attachment is stored: one object per file id. Only the
// gateway writes here, by copying an upload.
export const attachmentKey = (
  applicationId: string,
  channelId: string,
  fileId: string,
  extension: string,
): string => `${channelFiles(applicationId, channelId)}${fileId}.${extension}`;

// True for a key attachmentKey could have made for this application and channel.
export const isAttachmentKey = (
  applicationId: string,
  channelId: string,
  key: string,
): boolean => {
  const prefix = channelFiles(applicationId, channelId);
  if (!key.startsWith(prefix)) return false;
  const [fileId = "", extension = "", ...rest] = key
    .slice(prefix.length)
    .split(".");
  return rest.length === 0 && isUuid(fileId) && /^[a-z\d]+$/i.test(extension);
};

// Where a client PUTs an upload to a channel, and what its file message names
// it by. The URL signed for it stays valid for an hour, so no attachment is
// ever served from here.
export const uploadKey = (
  applicationId: string,
  channelId: string,
  fileId: string,
  extension: string,
): string =>
  `${UPLOAD_PREFIX}${attachmentKey(applicationId, channelId, fileId, extension)}`;

// True for a key uploadKey could have made for this application and channel.
export const isUploadKey = (
  applicationId: string,
  channelId: string,
  key: string,
): boolean =>
  key.startsWith(UPLOAD_PREFIX) &&
  isAttachmentKey(applicationId, channelId, key.slice(UPLOAD_PREFIX.length));
