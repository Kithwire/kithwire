import { createContext, useContext } from "react";
import type { CardRegistry } from "./CardRegistry";

export const CardRegistryContext = createContext<CardRegistry | null>(null);

/** The registry from `KithwireChatProvider`'s `cardRenderers`, if any. */
export function useCardRegistry(): CardRegistry | null {
  return useContext(CardRegistryContext);
}
