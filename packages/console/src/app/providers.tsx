"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createAdminClient } from "@/api/admin-client";
import { AdminClientProvider } from "@/api/context";
import { AdminApiError } from "@/api/errors";
import type { Fetch } from "@/api/request";
import { createConsoleAuth } from "@/auth/auth-client";
import { ConsoleAuthProvider } from "@/auth/context";
import { ThemeProvider } from "@/components/theme-provider";
import { ToastProvider } from "@/components/ui/toast";
import { API_ORIGIN } from "@/config";
import { buildNextParam, routes, toUrl } from "@/lib/routes";

/** A refusal will not change on retry; only transport and 5xx failures retry. */
const retry = (failures: number, error: unknown) =>
  failures < 2 && !(error instanceof AdminApiError && error.status < 500);

export function Providers({
  children,
  fetch,
}: {
  children: ReactNode;
  /** Injected in tests; the browser's `fetch` otherwise. */
  fetch?: Fetch;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const redirecting = useRef(false);

  // Keep the 401 redirect guard armed while navigating to or sitting on
  // `/sign-in/` so staggered 401 responses cannot overwrite the original `?next=`.
  useEffect(() => {
    if (!pathname.startsWith("/sign-in")) {
      redirecting.current = false;
    }
  }, [pathname]);

  const [queryClient] = useState(
    () =>
      new QueryClient({
        // No refetch on focus: reopening a Channel's Messages is a Content read.
        defaultOptions: { queries: { refetchOnWindowFocus: false, retry } },
      }),
  );
  const [client] = useState(() =>
    createAdminClient({
      origin: API_ORIGIN,
      fetch,
      onUnauthorized: () => {
        if (redirecting.current) return;
        redirecting.current = true;
        queryClient.clear();
        const next =
          typeof window !== "undefined"
            ? buildNextParam(window.location.pathname, window.location.search)
            : undefined;
        router.replace(toUrl(routes.signIn(next)));
      },
    }),
  );
  const [auth] = useState(() => {
    const inner = createConsoleAuth({ origin: API_ORIGIN, fetch });
    return {
      ...inner,
      signIn: async (email: string, password: string) => {
        const refusal = await inner.signIn(email, password);
        if (refusal === null) {
          redirecting.current = false;
        }
        return refusal;
      },
    };
  });
  return (
    <ThemeProvider>
      <ToastProvider>
        <QueryClientProvider client={queryClient}>
          <AdminClientProvider client={client}>
            <ConsoleAuthProvider auth={auth}>{children}</ConsoleAuthProvider>
          </AdminClientProvider>
        </QueryClientProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}
