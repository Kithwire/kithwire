import { useEffect, useState } from "react";
import { useKithwireChatContext } from "../providers/KithwireChatProvider";

type Presence = Map<string, "online" | "offline">;
const NOBODY: Presence = new Map();

/**
 * Who the gateway has reported online or offline to the signed-in identity;
 * what one identity was told is not carried over to the next.
 */
export function usePresence(): Presence {
  const { client, identityKey } = useKithwireChatContext();
  const [state, setState] = useState({ identityKey, presence: NOBODY });

  useEffect(() => {
    setState((prev) =>
      prev.identityKey === identityKey
        ? prev
        : { identityKey, presence: NOBODY },
    );
    return client.onPresenceUpdate((userId, status) =>
      setState((prev) => ({
        identityKey,
        presence: new Map(
          prev.identityKey === identityKey ? prev.presence : NOBODY,
        ).set(userId, status),
      })),
    );
  }, [client, identityKey]);

  return state.identityKey === identityKey ? state.presence : NOBODY;
}
