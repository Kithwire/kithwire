import { type ReactNode, Suspense } from "react";
import { ConsoleShell } from "@/components/shell/console-shell";

// Pages read their entity from the query string, which a static export only
// knows in the browser: the shell renders under Suspense.
export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <ConsoleShell>{children}</ConsoleShell>
    </Suspense>
  );
}
