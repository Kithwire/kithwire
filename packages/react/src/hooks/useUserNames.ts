import { useCallback, useContext } from "react";
import { otherUserName } from "@kithwire/chat-core";
import { useLocalization } from "../localization/provider";
import { useOptionalKithwireChatContext } from "../providers/KithwireChatProvider";
import { type UserNameLookup, UserNamesContext } from "../providers/user-names";

/**
 * Display names for user ids: `useUserNames()(userId)` is the provider's
 * `resolveUserName` answer, else the nickname the newest profile the gateway
 * sent gave the user, else `carried` (the name the item being shown carries,
 * such as `carriedSenderName(message)`) when no profile was sent, else
 * `undefined`; a nickname the user cleared stays cleared. It never returns
 * the id; show a localized fallback (`strings.UNKNOWN_USER`) when there is no
 * name. Another participant whose
 * name reads as the user's own label (`strings.YOU`) is set apart with
 * `strings.NAMED_LIKE_YOU`.
 */
export function useUserNames(): UserNameLookup {
  const lookup = useContext(UserNamesContext);
  const strings = useLocalization();
  const currentUserId = useOptionalKithwireChatContext()?.currentUserId;
  return useCallback(
    (userId, carried) => {
      const name = lookup(userId, carried);
      if (name === undefined || userId === currentUserId) return name;
      return otherUserName(name, strings.YOU, strings.NAMED_LIKE_YOU);
    },
    [lookup, strings, currentUserId],
  );
}
