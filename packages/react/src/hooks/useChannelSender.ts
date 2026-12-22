import { useEffect, useMemo, useRef } from "react";
import {
  type ChannelSendCallbacks,
  type ChannelSendTarget,
  createChannelSender,
} from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

/**
 * Sends of one channel screen through the host's callbacks
 * (`createChannelSender` in @kithwire/chat-core): `send` passes the message
 * through `onBeforeSendMessage` first, and `resend` retries a failed one;
 * both report to `onMessageSent` / `onSendFailed`. A send whose
 * `onBeforeSendMessage` answers after the user, the client or the channel
 * changed, or after the screen unmounted, is dropped. Pass the `useMessages`
 * result of the channel shown.
 */
export function useChannelSender(
  messages: ChannelSendTarget,
  callbacks: ChannelSendCallbacks,
): Pick<ReturnType<typeof createChannelSender>, "send" | "resend"> {
  const { client } = useKithwireChatContext();
  const latest = useRef(callbacks);
  useEffect(() => {
    latest.current = callbacks;
  });
  const { sendMessage, resend } = messages;
  const sender = useMemo(
    () =>
      createChannelSender(
        client,
        { sendMessage, resend },
        () => latest.current,
      ),
    [client, sendMessage, resend],
  );
  // Strict Mode mounts twice: the second mount opens the scope again.
  useEffect(() => sender.activate(), [sender]);
  return sender;
}
