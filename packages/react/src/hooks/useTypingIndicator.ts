import { useCallback, useEffect, useRef, useState } from "react";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";
import { useChannelScope } from "./use-channel-scope";

/** A `typing.start` is sent at most once per this interval while typing. */
const TYPING_THROTTLE_MS = 3_000;
const NOBODY: string[] = [];

/**
 * Who is typing in `channelId`, and throttled start/stop signals for the
 * current user. Starts empty for every channel and every signed-in identity.
 */
export function useTypingIndicator(channelId: string) {
  const { client } = useKithwireChatContext();
  const scope = useChannelScope(channelId);
  const [typing, setTyping] = useState({ scope, userIds: NOBODY });
  const throttle = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setTyping({ scope, userIds: NOBODY });
    const unsubscribe = client.onTypingUpdate((typingChannel, userId, on) => {
      if (typingChannel !== channelId) return;
      setTyping((prev) => {
        if (prev.scope !== scope) return prev;
        const others = prev.userIds.filter((id) => id !== userId);
        return { scope, userIds: on ? [...others, userId] : others };
      });
    });
    return () => {
      unsubscribe();
      if (throttle.current) clearTimeout(throttle.current);
      throttle.current = null;
    };
  }, [client, channelId, scope]);

  const startTyping = useCallback(() => {
    if (throttle.current) return;
    client.startTyping(channelId);
    throttle.current = setTimeout(() => {
      throttle.current = null;
    }, TYPING_THROTTLE_MS);
  }, [client, channelId]);

  const stopTyping = useCallback(() => {
    if (throttle.current) clearTimeout(throttle.current);
    throttle.current = null;
    client.stopTyping(channelId);
  }, [client, channelId]);

  return {
    typingUserIds: typing.scope === scope ? typing.userIds : NOBODY,
    startTyping,
    stopTyping,
  };
}
