import { randomUUID } from "node:crypto";
import { generateTestJWT } from "./jwt";

export interface UploadGrant {
  upload_url: string;
  storage_key: string;
  expires_at: string;
}

// What a file message names an upload by.
export interface UploadedFile {
  storage_key: string;
  file_name: string;
  mime_type: string;
  file_size: number;
}

const MIME_TYPES: Readonly<Record<string, string>> = {
  jpg: "image/jpeg",
  png: "image/png",
  pdf: "application/pdf",
  mp4: "video/mp4",
};

const declaredType = (fileName: string) =>
  MIME_TYPES[fileName.split(".").pop() ?? ""] ?? "application/octet-stream";

// A caller of the REST API: a session token, or a user of the default
// Application to issue one for.
export type Caller = string | { token: string };

export const authorization = async (caller: Caller) => ({
  Authorization: `Bearer ${
    typeof caller === "string" ? await generateTestJWT(caller) : caller.token
  }`,
  "Content-Type": "application/json",
});

// POST /channels/:id/uploads as `caller`: the raw answer.
export async function requestUpload(
  httpUrl: string,
  channelId: string,
  caller: Caller,
  fileName: string,
  fileSize: number,
): Promise<Response> {
  return fetch(`${httpUrl}/channels/${channelId}/uploads`, {
    method: "POST",
    headers: await authorization(caller),
    body: JSON.stringify({
      file_name: fileName,
      mime_type: declaredType(fileName),
      file_size: fileSize,
    }),
  });
}

// A presigned upload of `fileSize` bytes that nothing has been PUT to yet.
export async function reserveUpload(
  httpUrl: string,
  channelId: string,
  caller: Caller,
  fileName: string,
  fileSize: number,
): Promise<UploadGrant & UploadedFile> {
  const response = await requestUpload(
    httpUrl,
    channelId,
    caller,
    fileName,
    fileSize,
  );
  if (response.status !== 201)
    throw new Error(
      `Upload was not reserved: ${response.status} ${await response.text()}`,
    );
  return {
    ...((await response.json()) as UploadGrant),
    file_name: fileName,
    mime_type: declaredType(fileName),
    file_size: fileSize,
  };
}

// The real HTTP PUT a client makes to its presigned URL.
export const putUpload = (
  upload: Pick<UploadGrant, "upload_url"> & Pick<UploadedFile, "mime_type">,
  body: string | Uint8Array,
): Promise<Response> =>
  fetch(upload.upload_url, {
    method: "PUT",
    headers: { "Content-Type": upload.mime_type },
    body,
  });

// Reserves an upload and stores `body` in RustFS: what a file message may
// then attach.
export async function uploadFile(
  httpUrl: string,
  channelId: string,
  caller: Caller,
  fileName: string,
  body: string | Uint8Array = "file body",
): Promise<UploadedFile> {
  const size =
    typeof body === "string"
      ? new TextEncoder().encode(body).length
      : body.length;
  const upload = await reserveUpload(
    httpUrl,
    channelId,
    caller,
    fileName,
    size,
  );
  const stored = await putUpload(upload, body);
  if (!stored.ok)
    throw new Error(`Storage refused the upload: ${stored.status}`);
  return {
    storage_key: upload.storage_key,
    file_name: upload.file_name,
    mime_type: upload.mime_type,
    file_size: upload.file_size,
  };
}

// POST /channels/:id/messages with one attachment: the raw answer.
export async function sendFileMessage(
  httpUrl: string,
  channelId: string,
  caller: Caller,
  attachment: Partial<UploadedFile> &
    Pick<UploadedFile, "storage_key" | "file_name">,
  clientMsgId: string = randomUUID(),
): Promise<Response> {
  // Only what the body accepts: a grant's URL and expiry are not part of it.
  const { storage_key, file_name, mime_type, file_size } = attachment;
  return fetch(`${httpUrl}/channels/${channelId}/messages`, {
    method: "POST",
    headers: await authorization(caller),
    body: JSON.stringify({
      type: "file",
      content: file_name,
      client_msg_id: clientMsgId,
      attachments: [{ storage_key, file_name, mime_type, file_size }],
    }),
  });
}
