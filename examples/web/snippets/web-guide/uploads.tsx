import { type ChatClient, useUpload } from "@kithwire/chat-react";

// #region use-upload
function AttachButton({ channelId }: { channelId: string }) {
  const { uploadAndSend, uploading, error } = useUpload(channelId);
  return (
    <label>
      {uploading ? "Uploading…" : "Attach"}
      <input
        type="file"
        hidden
        disabled={uploading}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Resolves the stored Message, or null when the upload failed.
          if (file) void uploadAndSend(file);
        }}
      />
      {error && <span role="alert">{error}</span>}
    </label>
  );
}
// #endregion

// #region by-hand
async function sendFile(client: ChatClient, channelId: string, file: File) {
  const attachment = {
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    fileSize: file.size,
  };
  // 1. A presigned PUT bound to the declared size.
  const { uploadUrl, storageKey } = await client.requestUpload(
    channelId,
    attachment,
  );
  // 2. The bytes go straight to storage.
  const put = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": attachment.mimeType },
    body: file,
  });
  if (!put.ok) throw new Error(`Storage refused the upload: ${put.status}`);
  // 3. The file message, over REST.
  return client.sendFileMessage(channelId, {
    content: file.name,
    attachments: [{ storageKey, ...attachment }],
  });
}
// #endregion

export { AttachButton, sendFile };
