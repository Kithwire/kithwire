import { type ReactNode, Suspense } from "react";
import { KithwireMark } from "@/components/icons";
import { ThemeToggle } from "@/components/theme-provider";
import { strings } from "@/strings";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-backdrop relative isolate flex min-h-dvh flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 px-[min(5vw,1.5rem)] py-4">
        <div className="flex min-w-0 items-center gap-2.5 text-lg font-semibold tracking-tight text-foreground">
          <KithwireMark />
          <span>{strings.product}</span>
        </div>
        <ThemeToggle />
      </header>
      <main className="grid flex-1 grid-cols-1 place-items-center px-[min(5vw,1.5rem)] pb-12">
        <div className="w-full min-w-0 max-w-[26rem] [overflow-wrap:anywhere]">
          <Suspense>{children}</Suspense>
        </div>
      </main>
    </div>
  );
}
