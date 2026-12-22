import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
import type {
  ChatClient,
  Message,
  SendFileMessageParams,
} from "@kithwire/chat-core";
import { useLocalization } from "../localization/provider";
import type { ChatStringSet } from "../localization/types";
import type { PickedFile } from "../platform/types";
import { useChannelScope } from "./use-channel-scope";
import { useKithwireChatContext } from "../providers/ChatProvider";

/** The bounded in-memory transport supports files up to 10 MiB. */
export const MAX_IN_MEMORY_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Fail hung presigned storage PUTs promptly instead of spinning indefinitely. */
const UPLOAD_PUT_TIMEOUT_MS = 15_000;
/** RFC 2046: the type of binary data whose type is unknown. */
const UNKNOWN_BINARY_TYPE = "application/octet-stream";

/** Why an upload stopped; each maps to one localised message. */
export type UploadFailure = "too_large" | "size_changed" | "failed";

class UploadError extends Error {
  constructor(readonly reason: UploadFailure) {
    super(reason);
  }
}

const FAILURE_TEXT: Record<
  UploadFailure,
  keyof Pick<
    ChatStringSet,
    "UPLOAD_TOO_LARGE" | "UPLOAD_SIZE_MISMATCH" | "UPLOAD_FAILED"
  >
> = {
  too_large: "UPLOAD_TOO_LARGE",
  size_changed: "UPLOAD_SIZE_MISMATCH",
  failed: "UPLOAD_FAILED",
};

const fitsInMemory = (bytes: number) =>
  Number.isSafeInteger(bytes) &&
  bytes > 0 &&
  bytes <= MAX_IN_MEMORY_UPLOAD_BYTES;

/**
 * Read a picked file's bytes. A declared size is checked before reading, so
 * an oversized file is never loaded; an unknown size is checked on the bytes.
 */
async function readBounded(file: PickedFile): Promise<Blob> {
  if (file.fileSize !== undefined && !fitsInMemory(file.fileSize))
    throw new UploadError("too_large");
  // Passing a {uri} object to fetch serializes it rather than sending the file bytes on modern React Native.
  const bytes = await (await fetch(file.uri)).blob();
  if (!fitsInMemory(bytes.size)) throw new UploadError("too_large");
  if (file.fileSize !== undefined && bytes.size !== file.fileSize)
    throw new UploadError("size_changed");
  return bytes;
}

// Keep only the picker reference for a failed transfer. Once storage accepts
// the bytes, a lost post response must reuse both the object and the message ID.
async function storeFile(
  client: ChatClient,
  channelId: string,
  file: PickedFile,
  content: string | undefined,
  abandoned: () => boolean,
): Promise<SendFileMessageParams | null> {
  const bytes = await readBounded(file);
  // Reading took time: the upload URL would be signed for whoever is here now.
  if (abandoned()) return null;
  const mimeType = file.mimeType ?? UNKNOWN_BINARY_TYPE;
  const attachment = {
    fileName: file.fileName,
    mimeType,
    fileSize: bytes.size,
  };
  const { uploadUrl, storageKey } = await client.requestUpload(
    channelId,
    attachment,
  );
  if (abandoned()) return null;
  const controller =
    typeof AbortController === "function" ? new AbortController() : undefined;
  const timer = controller
    ? setTimeout(() => controller.abort(), UPLOAD_PUT_TIMEOUT_MS)
    : undefined;
  let put: Response;
  try {
    put = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": mimeType },
      body: bytes,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (!put.ok) throw new UploadError("failed");
  return {
    clientMsgId: uuidv4(),
    content: content ?? file.fileName,
    attachments: [{ storageKey, ...attachment }],
  };
}

interface UploadState {
  uploading: boolean;
  error: string | null;
  failure: UploadFailure | null;
  retry?: () => void;
}

const IDLE: UploadState = { uploading: false, error: null, failure: null };

function uploadFailure(
  cause: unknown,
  strings: ChatStringSet,
  retry: () => void,
): UploadState {
  const failure = cause instanceof UploadError ? cause.reason : "failed";
  return {
    uploading: false,
    error: strings[FAILURE_TEXT[failure]],
    failure,
    retry: failure === "failed" ? retry : undefined,
  };
}

// A retry belongs to just this file. A successful PUT stays complete even if
// the final request fails or loses its acknowledgement.
function startUpload(
  client: ChatClient,
  channelId: string,
  file: PickedFile,
  content: string | undefined,
  abandoned: () => boolean,
  report: (state: UploadState) => void,
  strings: ChatStringSet,
): Promise<Message | null> {
  let stored: SendFileMessageParams | null = null;
  async function send(): Promise<Message | null> {
    if (abandoned()) return null;
    report({ ...IDLE, uploading: true });
    try {
      stored ??= await storeFile(client, channelId, file, content, abandoned);
      if (!stored || abandoned()) return null;
      const sent = await client.sendFileMessage(channelId, stored);
      if (!abandoned()) report(IDLE);
      return sent;
    } catch (cause) {
      if (abandoned()) return null;
      report(uploadFailure(cause, strings, send));
      return null;
    }
  }
  return send();
}

/**
 * Upload a picked file to storage and post it as a file message. An upload
 * belongs to the identity and channel that started it and to the component
 * that asked:
 * once that identity is gone or the component has unmounted, nothing more is
 * requested, posted or reported for it, and it resolves `null`.
 */
export function useUpload(channelId: string) {
  const { client } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const strings = useLocalization();
  const [state, setState] = useState({ scope, ...IDLE });
  // The identity and channel this hook is mounted for; none once unmounted.
  const mounted = useRef<string | null>(scope);
  const pending = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    mounted.current = scope;
    return () => {
      mounted.current = null;
      pending.current = undefined;
    };
  }, [scope]);

  const dismiss = useCallback(() => {
    if (mounted.current !== scope) return;
    pending.current = undefined;
    setState({ scope, ...IDLE });
  }, [scope]);

  const uploadAndSend = useCallback(
    (file: PickedFile, content?: string): Promise<Message | null> => {
      const epoch = client.identityEpoch;
      const abandoned = () =>
        mounted.current !== scope || client.identityEpoch !== epoch;
      const report = (next: UploadState) => {
        // Consume this attempt before the next render, including on a double tap.
        const retry = () => {
          if (pending.current === retry) next.retry?.();
        };
        pending.current = next.retry ? retry : undefined;
        setState({ scope, ...next, retry: pending.current });
      };
      return startUpload(
        client,
        channelId,
        file,
        content,
        abandoned,
        report,
        strings,
      );
    },
    [client, channelId, scope, strings],
  );

  const own = state.scope === scope ? state : IDLE;
  return {
    uploading: own.uploading,
    error: own.error,
    failure: own.failure,
    retry: own.retry,
    dismiss,
    uploadAndSend,
  };
}
