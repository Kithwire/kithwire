"use client";

import { createContext, type ReactNode, useContext } from "react";
import type { ConsoleAuth } from "./auth-client";

const ConsoleAuthContext = createContext<ConsoleAuth | null>(null);

export function ConsoleAuthProvider({
  auth,
  children,
}: {
  auth: ConsoleAuth;
  children: ReactNode;
}) {
  return (
    <ConsoleAuthContext.Provider value={auth}>
      {children}
    </ConsoleAuthContext.Provider>
  );
}

export function useConsoleAuth(): ConsoleAuth {
  const auth = useContext(ConsoleAuthContext);
  if (!auth) throw new Error("useConsoleAuth needs a ConsoleAuthProvider");
  return auth;
}
