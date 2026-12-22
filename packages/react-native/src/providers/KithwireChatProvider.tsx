import React, { useMemo, type ReactNode } from "react";
import type {
  ChatClient,
  ChatClientOptions,
  UserNameResolver,
} from "@kithwire/chat-core";
import type { ThemeAppearance } from "../theme/standard";
import type { ChatTheme, DeepPartial } from "../theme/types";
import type { ChatStringSet } from "../localization/types";
import type { PlatformServices } from "../platform/types";
import type { CardRenderer } from "../components/cards/types";
import { CardRegistry } from "../components/cards/CardRegistry";
import { CardRegistryContext } from "../components/cards/card-registry-context";
import { ChatProvider } from "./ChatProvider";
import { ThemeProvider } from "./ThemeProvider";
import { LocalizationProvider } from "../localization/provider";
import { PlatformServiceProvider } from "./PlatformServiceProvider";
import { DialogProvider } from "./DialogProvider";

export interface KithwireChatProviderProps {
  client: ChatClient;
  userId: string;
  timeouts?: ChatClientOptions["timeouts"];
  cache?: ChatClientOptions["cache"];
  theme?: ChatTheme;
  /** Partial overrides merged onto the resolved Standard theme while preserving `appearance`. */
  themeOverrides?: DeepPartial<ChatTheme>;
  /** Theme appearance. Defaults to `"light"`; `"system"` follows the device. */
  appearance?: ThemeAppearance | "system";
  strings?: Partial<ChatStringSet>;
  platformServices?: PlatformServices;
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
  themeOverrides,
  appearance = "light",
  strings,
  platformServices,
  cardRenderers,
  resolveUserName,
  children,
}: KithwireChatProviderProps) {
  const registry = useMemo(
    () => (cardRenderers ? CardRegistry.fromMap(cardRenderers) : null),
    [cardRenderers],
  );

  return (
    <ChatProvider
      client={client}
      userId={userId}
      timeouts={timeouts}
      cache={cache}
      resolveUserName={resolveUserName}
    >
      <ThemeProvider
        theme={theme}
        themeOverrides={themeOverrides}
        appearance={appearance}
      >
        <LocalizationProvider strings={strings}>
          <PlatformServiceProvider services={platformServices}>
            <DialogProvider>
              <CardRegistryContext.Provider value={registry}>
                {children}
              </CardRegistryContext.Provider>
            </DialogProvider>
          </PlatformServiceProvider>
        </LocalizationProvider>
      </ThemeProvider>
    </ChatProvider>
  );
}
