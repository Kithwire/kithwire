import { useCallback, useEffect, useState } from "react";
import { type ReadPointers, trackReadReceipts } from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";
import { useChannelScope } from "./use-channel-scope";

const NONE: ReadPointers = new Map();

interface ReceiptsState {
  /** The identity and channel these were loaded for. */
  scope: string;
  receipts: ReadPointers;
  error: Error | null;
}

/**
 * Last-read message id per user in `channelId` (`trackReadReceipts` in
 * @kithwire/chat-core): the stored receipts, raised by live `read.updated`
 * events and loaded again whenever the connection returns. Starts empty for
 * every channel and every signed-in identity.
 */
export function useReadReceipts(channelId: string) {
  const { client } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const [state, setState] = useState<ReceiptsState>({
    scope,
    receipts: NONE,
    error: null,
  });

  useEffect(() => {
    setState({ scope, receipts: NONE, error: null });
    const mine = (update: (prev: ReceiptsState) => ReceiptsState) =>
      setState((prev) => (prev.scope === scope ? update(prev) : prev));
    return trackReadReceipts(client, channelId, {
      onReceipts: (receipts) =>
        mine((prev) => ({ ...prev, receipts, error: null })),
      onError: (error) => mine((prev) => ({ ...prev, error })),
    });
  }, [client, channelId, scope]);

  const markAsRead = useCallback(
    (lastReadMsgId: number) => client.markAsRead(channelId, lastReadMsgId),
    [client, channelId],
  );
  const own = state.scope === scope;
  return {
    receipts: own ? state.receipts : NONE,
    /** Why the stored receipts could not be loaded; live updates still apply. */
    error: own ? state.error : null,
    markAsRead,
  };
}
