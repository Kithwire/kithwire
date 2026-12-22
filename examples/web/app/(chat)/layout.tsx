import type { ReactNode } from "react";
import { Providers } from "../providers";
import { AppShell } from "../shell";

// The chat is client-driven (sessions from the demo backend, WebSockets in
// effects); static prerendering adds nothing and trips Next 15's RSC boundary
// when the SDK's CJS bundle calls hooks during the server render.
export const dynamic = "force-dynamic";

/** One client and one WebSocket for every chat route: switching channels keeps them. */
export default function ChatLayout({ children }: { children: ReactNode }) {
  return (
    <Providers>
      <AppShell>{children}</AppShell>
    </Providers>
  );
}
