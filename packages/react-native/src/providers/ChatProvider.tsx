import React, {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import {
  createAttachmentUrls,
  type ChatClient,
  type ChatClientOptions,
  type UserNameResolver,
} from "@kithwire/chat-core";
import type { ChatContextValue } from "../contexts/types";
import { useClientConnection } from "./use-client-connection";
import { useIdentityKey } from "./use-identity-key";
import { UserNamesContext, useUserNameLookup } from "./user-names";

const ChatContext = createContext<ChatContextValue | null>(null);

export interface ChatProviderProps {
  client: ChatClient;
  userId: string;
  timeouts?: ChatClientOptions["timeouts"];
  cache?: ChatClientOptions["cache"];
  /** Your own directory of display names; see `KithwireChatProvider`. */
  resolveUserName?: UserNameResolver;
  children: ReactNode;
}

/**
 * The connection and the signed-in identity, without theme, strings, card
 * renderers or platform services: `KithwireChatProvider` is this plus those.
 */
export function ChatProvider({
  client,
  userId,
  timeouts,
  cache,
  resolveUserName,
  children,
}: ChatProviderProps) {
  const { connectionState, connectionError } = useClientConnection(
    client,
    userId,
    { timeouts, cache },
  );
  const identityKey = useIdentityKey(client, userId);
  const userNames = useUserNameLookup(client, identityKey, resolveUserName);
  const attachmentUrls = useMemo(
    () => createAttachmentUrls({ client, now: Date.now }),
    [client, identityKey],
  );
  const value = useMemo<ChatContextValue>(
    () => ({
      client,
      connectionState,
      connectionError,
      currentUserId: userId,
      identityKey,
      attachmentUrls,
    }),
    [
      client,
      connectionState,
      connectionError,
      userId,
      identityKey,
      attachmentUrls,
    ],
  );
  return (
    <ChatContext.Provider value={value}>
      <UserNamesContext.Provider value={userNames}>
        {children}
      </UserNamesContext.Provider>
    </ChatContext.Provider>
  );
}

/** Non-throwing variant for SDK components that may render outside the provider. */
export function useOptionalKithwireChatContext(): ChatContextValue | null {
  return useContext(ChatContext);
}

export function useKithwireChatContext(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx)
    throw new Error(
      "useKithwireChatContext must be used within KithwireChatProvider",
    );
  return ctx;
}
