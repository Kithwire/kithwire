import { useCallback, useEffect, useRef, useState } from "react";
import type { Message } from "@kithwire/chat-core";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";
import { useChannelScope } from "./use-channel-scope";

const NO_RESULTS: Message[] = [];
const idle = (scope: string) => ({
  scope,
  results: NO_RESULTS,
  loading: false,
});

/**
 * Search `channelId`. Only the latest search updates `results`, so a slow
 * earlier query cannot overwrite a newer one, and no search outlives the
 * channel or the signed-in identity it was made for; a failed search rejects.
 */
export function useMessageSearch(channelId: string) {
  const { client } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const [state, setState] = useState(() => idle(scope));
  const latest = useRef(0);

  useEffect(() => {
    latest.current += 1;
    setState(idle(scope));
  }, [scope]);

  const search = useCallback(
    async (query: string) => {
      const request = ++latest.current;
      const isLatest = () => request === latest.current;
      setState((prev) => ({
        ...(prev.scope === scope ? prev : idle(scope)),
        loading: true,
      }));
      try {
        const results = await client.searchMessages(channelId, query);
        if (isLatest()) setState({ scope, results, loading: false });
      } finally {
        if (isLatest()) setState((prev) => ({ ...prev, loading: false }));
      }
    },
    [client, channelId, scope],
  );

  const own = state.scope === scope ? state : idle(scope);
  return { results: own.results, loading: own.loading, search };
}
