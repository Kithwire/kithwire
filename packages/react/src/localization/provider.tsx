import React, {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { ChatStringSet } from "./types";
import { EnglishStringSet } from "./en";

const LocalizationContext = createContext<ChatStringSet>(EnglishStringSet);

interface Props {
  strings?: Partial<ChatStringSet>;
  children: ReactNode;
}

export function LocalizationProvider({ strings, children }: Props) {
  const merged = useMemo(
    () => (strings ? { ...EnglishStringSet, ...strings } : EnglishStringSet),
    [strings],
  );
  return (
    <LocalizationContext.Provider value={merged}>
      {children}
    </LocalizationContext.Provider>
  );
}

export function useLocalization(): ChatStringSet {
  return useContext(LocalizationContext);
}
