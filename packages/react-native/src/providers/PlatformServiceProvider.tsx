import React, { createContext, useContext, type ReactNode } from "react";
import type { PlatformServices } from "../platform/types";

const PlatformServiceContext = createContext<PlatformServices | null>(null);

interface Props {
  services?: PlatformServices;
  children: ReactNode;
}

export function PlatformServiceProvider({ services, children }: Props) {
  return (
    <PlatformServiceContext.Provider value={services ?? null}>
      {children}
    </PlatformServiceContext.Provider>
  );
}

export function usePlatformServices(): PlatformServices | null {
  return useContext(PlatformServiceContext);
}
