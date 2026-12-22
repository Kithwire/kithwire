import {
  createContext,
  useCallback,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  type ChatClient,
  createUserNames,
  type UserNameResolver,
  userDisplayName,
} from "@kithwire/chat-core";

/**
 * The name to show for a user id, or nothing: a caller then shows its
 * fallback. `carried` is the name the item being shown carries for its own
 * user (a message's sender profile), used only when the client has learned
 * no profile for the user.
 */
export type UserNameLookup = (
  userId: string,
  carried?: string,
) => string | undefined;

const NO_NAME: UserNameLookup = (_userId, carried) => carried;

export const UserNamesContext = createContext<UserNameLookup>(NO_NAME);

/**
 * The provider's lookup: the host's `resolveUserName` first, then the names
 * the profiles the client was sent for the signed-in identity. Its identity
 * changes when either does, so what shows a name renders again.
 */
export function useUserNameLookup(
  client: ChatClient,
  identityKey: string,
  resolveUserName: UserNameResolver | undefined,
): UserNameLookup {
  // One store per identity: the next user's first render shows none of the
  // names the previous one learned.
  const names = useMemo(() => createUserNames(client), [client, identityKey]);
  const learned = useSyncExternalStore(
    names.subscribe,
    names.getSnapshot,
    names.getSnapshot,
  );
  return useCallback(
    (userId, carried) =>
      userDisplayName(userId, learned, resolveUserName, carried),
    [learned, resolveUserName],
  );
}
