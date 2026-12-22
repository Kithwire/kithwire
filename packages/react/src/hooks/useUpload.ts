import { useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "@kithwire/chat-core";
import { useLocalization } from "../localization/provider";
import { useChannelScope } from "./use-channel-scope";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

/** RFC 2046: the type of binary data whose type is unknown. */
const UNKNOWN_BINARY_TYPE = "application/octet-stream";

interface UploadState {
  uploading: boolean;
  error: string | null;
}

const IDLE: UploadState = { uploading: false, error: null };

/**
 * Upload a browser File to storage and post it as a file message. An upload
 * belongs to the identity and channel that started it and to the component
 * that asked:
 * once that identity is gone or the component has unmounted, it is neither
 * posted nor reported, and resolves `null`.
 */
export function useUpload(channelId: string) {
  const { client } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const strings = useLocalization();
  const [state, setState] = useState({ scope, ...IDLE });
  // The identity and channel this hook is mounted for; none once unmounted.
  const mounted = useRef<string | null>(scope);
  useEffect(() => {
    mounted.current = scope;
    return () => {
      mounted.current = null;
    };
  }, [scope]);

  const uploadAndSend = useCallback(
    async (file: File, content?: string): Promise<Message | null> => {
      // The client's own count: it ends an identity before any render says so.
      const epoch = client.identityEpoch;
      const abandoned = () =>
        mounted.current !== scope || client.identityEpoch !== epoch;
      const report = (next: UploadState) => {
        if (!abandoned()) setState({ scope, ...next });
      };
      // A file chosen after the user or the channel changed is not read.
      if (abandoned()) return null;
      report({ uploading: true, error: null });
      try {
        const attachment = {
          fileName: file.name,
          mimeType: file.type || UNKNOWN_BINARY_TYPE,
          fileSize: file.size,
        };
        const { uploadUrl, storageKey } = await client.requestUpload(
          channelId,
          attachment,
        );
        if (abandoned()) return null;
        const put = await fetch(uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": attachment.mimeType },
          body: file,
        });
        if (!put.ok)
          throw new Error(`Storage refused the upload: ${put.status}`);
        // Posting now would send the file as whoever signed in meanwhile.
        if (abandoned()) return null;
        const sent = await client.sendFileMessage(channelId, {
          content: content ?? file.name,
          attachments: [{ storageKey, ...attachment }],
        });
        report(IDLE);
        return sent;
      } catch {
        report({ uploading: false, error: strings.UPLOAD_FAILED });
        return null;
      }
    },
    [client, channelId, scope, strings],
  );

  const own = state.scope === scope ? state : IDLE;
  return { uploading: own.uploading, error: own.error, uploadAndSend };
}
