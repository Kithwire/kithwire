import { LocalizationProvider } from "../localization/provider";
import type { ChatStringSet } from "../localization/types";
import React, {
  createContext,
  useContext,
  useMemo,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  createAttachmentUrls,
  type AttachmentUrls,
  type ChatClient,
  type ConnectionState,
  type ChatClientOptions,
  type UserNameResolver,
} from "@kithwire/chat-core";
import type { ThemeAppearance } from "../theme/standard";
import type { WebTheme } from "../theme/types";
import type { CardRenderer } from "../components/cards/types";
import { CardRegistry } from "../components/cards/CardRegistry";
import { CardRegistryContext } from "../components/cards/card-registry-context";
import { useClientConnection } from "./use-client-connection";
import { useIdentityKey } from "./use-identity-key";
import { UserNamesContext, useUserNameLookup } from "./user-names";
import { cssVariables } from "../components/css-variables";

interface KithwireChatContextValue {
  client: ChatClient;
  connectionState: ConnectionState;
  /** Why the last `connect` failed; cleared once the client connects. */
  connectionError: Error | null;
  currentUserId: string;
  /**
   * Names the signed-in identity; changes when the user does and when the
   * client ends the identity itself. State is keyed by it, not by the user.
   */
  identityKey: string;
  /** Re-signs expired attachment URLs; one per provider and identity. */
  attachmentUrls: AttachmentUrls;
}

interface PortalThemeContextValue {
  appearance?: ThemeAppearance | "system";
  themeStyle?: CSSProperties;
}

const KithwireChatContext = createContext<KithwireChatContextValue | null>(
  null,
);
const PortalThemeContext = createContext<PortalThemeContextValue>({});
export { CardRegistryContext };

export interface KithwireChatProviderProps {
  client: ChatClient;
  userId: string;
  timeouts?: ChatClientOptions["timeouts"];
  cache?: ChatClientOptions["cache"];
  theme?: WebTheme;
  /**
   * Standard theme appearance. Without it the root inherits host
   * `--color-kithwire-*` values, which default to the light palette; `"system"`
   * follows the OS `prefers-color-scheme` setting.
   */
  appearance?: ThemeAppearance | "system";
  strings?: Partial<ChatStringSet>;
  cardRenderers?: Record<string, CardRenderer>;
  /**
   * Your own directory of display names: the name to show for a user id, or
   * nothing when you have none. It wins over the nicknames delivered
   * messages carry, and fills in where Kithwire has only an id (who is typing,
   * history loaded before the sender wrote). Keep its identity stable
   * (define it outside the component, or `useCallback`): everything that
   * shows a name renders again when it changes.
   */
  resolveUserName?: UserNameResolver;
  children: ReactNode;
}

export function KithwireChatProvider({
  client,
  userId,
  timeouts,
  cache,
  theme,
  appearance,
  cardRenderers,
  resolveUserName,
  strings,
  children,
}: KithwireChatProviderProps) {
  const { connectionState, connectionError } = useClientConnection(
    client,
    userId,
    { timeouts, cache },
  );
  const registry = useMemo(
    () => (cardRenderers ? CardRegistry.fromMap(cardRenderers) : null),
    [cardRenderers],
  );
  const identityKey = useIdentityKey(client, userId);
  const userNames = useUserNameLookup(client, identityKey, resolveUserName);
  const attachmentUrls = useMemo(
    () => createAttachmentUrls({ client, now: Date.now }),
    [client, identityKey],
  );
  const value = useMemo<KithwireChatContextValue>(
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

  const themeStyle = useMemo(
    () => (theme ? cssVariables(theme) : undefined),
    [theme],
  );
  const portalTheme = useMemo<PortalThemeContextValue>(
    () => ({ appearance, themeStyle }),
    [appearance, themeStyle],
  );

  return (
    <KithwireChatContext.Provider value={value}>
      <PortalThemeContext.Provider value={portalTheme}>
        <LocalizationProvider strings={strings}>
          <CardRegistryContext.Provider value={registry}>
            <UserNamesContext.Provider value={userNames}>
              <div
                data-testid="kithwire-chat-root"
                data-kithwire-appearance={appearance}
                style={themeStyle}
              >
                {children}
              </div>
            </UserNamesContext.Provider>
          </CardRegistryContext.Provider>
        </LocalizationProvider>
      </PortalThemeContext.Provider>
    </KithwireChatContext.Provider>
  );
}

/** Provider appearance and inline CSS token overrides for portaled overlays. */
export function usePortalTheme(): PortalThemeContextValue {
  return useContext(PortalThemeContext);
}

/** Non-throwing variant for SDK components that may render outside the provider. */
export function useOptionalKithwireChatContext(): KithwireChatContextValue | null {
  return useContext(KithwireChatContext);
}

export function useKithwireChatContext(): KithwireChatContextValue {
  const ctx = useContext(KithwireChatContext);
  if (!ctx)
    throw new Error(
      "useKithwireChatContext must be used within KithwireChatProvider",
    );
  return ctx;
}
