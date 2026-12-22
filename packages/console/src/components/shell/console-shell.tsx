"use client";

import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AdminApiError } from "@/api/errors";
import { useConsoleAuth } from "@/auth/context";
import { CloseIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useMe } from "@/hooks/use-me";
import { keys } from "@/lib/query-keys";
import { buildNextParam, routes, toUrl } from "@/lib/routes";
import { strings } from "@/strings";
import { ErrorState } from "../states";
import { CommandPalette } from "./command-palette";
import { Sidebar } from "./sidebar";
import { SignOutButton } from "./sign-out-button";
import { TopBar } from "./top-bar";

const SESSION_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const SESSION_VISIBILITY_DEBOUNCE_MS = 5 * 60 * 1000;
const DESKTOP_MEDIA_QUERY = "(min-width: 768px)";

/**
 * Touches Better Auth's `/api/auth/get-session` on mount and periodically while
 * the Console is open so active 7-day rolling sessions actually extend
 * (docs/console.md). Expired sessions clear the cache and redirect to sign-in;
 * cross-tab identity switches clear the cache and reload `/me`; transient
 * network/5xx errors leave the UI intact.
 */
function useRollingSession(
  currentUserId: string | undefined,
  refetchMe: () => Promise<unknown>,
) {
  const auth = useConsoleAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const lastTouch = useRef(0);
  const inFlight = useRef(false);
  const refetchMeRef = useRef(refetchMe);
  refetchMeRef.current = refetchMe;

  useEffect(() => {
    if (currentUserId === undefined) return;
    const controller = new AbortController();
    const touch = () => {
      if (inFlight.current) return;
      inFlight.current = true;
      lastTouch.current = Date.now();
      void auth
        .getSession({ signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          if (result.status === "expired") {
            queryClient.clear();
            const next =
              typeof window !== "undefined"
                ? buildNextParam(
                    window.location.pathname,
                    window.location.search,
                  )
                : undefined;
            router.replace(toUrl(routes.signIn(next)));
            return;
          }
          if (
            result.status === "active" &&
            result.userId !== undefined &&
            result.userId !== currentUserId
          ) {
            queryClient.clear();
            void refetchMeRef.current();
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight.current = false;
        });
    };
    touch();
    const interval = setInterval(() => {
      if (
        typeof document === "undefined" ||
        document.visibilityState === "visible"
      ) {
        touch();
      }
    }, SESSION_REFRESH_INTERVAL_MS);
    const onVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastTouch.current >= SESSION_VISIBILITY_DEBOUNCE_MS
      ) {
        touch();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    return () => {
      controller.abort();
      inFlight.current = false;
      clearInterval(interval);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
    };
  }, [currentUserId, auth, queryClient, router]);
}

function ShellSkeleton() {
  return (
    <div
      className="flex min-h-screen bg-background"
      aria-busy="true"
      aria-label={strings.common.loading}
    >
      <div className="hidden w-64 shrink-0 border-r bg-sidebar p-4 md:grid md:content-start md:gap-4">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-9 w-full" />
        <div className="grid gap-2 pt-2">
          <Skeleton className="h-7 w-full" />
          <Skeleton className="h-7 w-5/6" />
          <Skeleton className="h-7 w-4/6" />
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-16 items-center justify-between border-b bg-card px-6">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-7 w-32" />
        </div>
        <div className="mx-auto grid w-full max-w-6xl content-start gap-4 p-8">
          <Skeleton className="h-7 w-48" />
          <Skeleton className="h-4 w-60" />
          <Skeleton className="mt-2 h-48 w-full" />
        </div>
      </div>
    </div>
  );
}

/**
 * The signed-in frame: the Operator is loaded before any page renders. A 401
 * from `/me` has already sent the browser to sign in; any other failure
 * offers Retry and still lets the Operator sign out.
 */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [confirmedUserId, setConfirmedUserId] = useState<string | undefined>(
    undefined,
  );
  const resolvedUserId = me.isSuccess ? me.data.id : undefined;
  const switchingOperator =
    resolvedUserId !== undefined &&
    confirmedUserId !== undefined &&
    confirmedUserId !== resolvedUserId;

  useEffect(() => {
    if (resolvedUserId === undefined) return;
    if (confirmedUserId !== undefined && confirmedUserId !== resolvedUserId) {
      queryClient.removeQueries({
        predicate: (query) =>
          !(
            query.queryKey.length === keys.me.length &&
            query.queryKey[0] === keys.me[0]
          ),
      });
      setMobileOpen(false);
      setPaletteOpen(false);
    }
    if (confirmedUserId !== resolvedUserId) {
      setConfirmedUserId(resolvedUserId);
    }
  }, [resolvedUserId, confirmedUserId, queryClient]);

  useRollingSession(resolvedUserId, () => me.refetch());

  useEffect(() => {
    if (
      !mobileOpen ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }
    const media = window.matchMedia(DESKTOP_MEDIA_QUERY);
    if (media.matches) {
      setMobileOpen(false);
      return;
    }
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setMobileOpen(false);
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [mobileOpen]);

  if (
    me.isPending ||
    switchingOperator ||
    (me.error instanceof AdminApiError && me.error.isUnauthorized)
  ) {
    return <ShellSkeleton />;
  }
  if (me.isError) {
    return (
      <div className="mx-auto grid max-w-xl gap-2 py-10">
        <ErrorState error={me.error} onRetry={() => me.refetch()} />
        <div className="flex justify-end px-4">
          <SignOutButton />
        </div>
      </div>
    );
  }
  return (
    <div key={me.data.id} className="flex min-h-screen bg-background">
      <a
        href="#console-main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-1.5 focus:text-sm focus:text-primary-foreground"
      >
        {strings.common.skipToContent}
      </a>
      <Sidebar me={me.data} className="hidden md:flex" />
      <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogPortal>
          <DialogOverlay className="md:hidden" />
          <DialogPrimitive.Popup
            aria-modal="true"
            className="fixed inset-y-0 left-0 z-50 flex w-64 max-w-[85vw] bg-sidebar shadow-xl focus:outline-none md:hidden"
          >
            <DialogTitle className="sr-only">{strings.product}</DialogTitle>
            <DialogDescription className="sr-only">
              {strings.common.openMenu}
            </DialogDescription>
            <Sidebar
              me={me.data}
              onNavigate={() => setMobileOpen(false)}
              className="h-full w-full border-r-0"
            />
            <DialogPrimitive.Close
              render={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={strings.common.closeMenu}
                  className="absolute top-2.5 right-2.5"
                >
                  <CloseIcon className="size-4" />
                </Button>
              }
            />
          </DialogPrimitive.Popup>
        </DialogPortal>
      </Dialog>
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          mobileOpen={mobileOpen}
          onOpenMobile={() => setMobileOpen(true)}
          onOpenPalette={() => setPaletteOpen(true)}
        />
        <main
          id="console-main"
          className="min-w-0 flex-1 px-[min(5vw,1rem)] py-6 sm:px-8 sm:py-8 lg:px-10"
        >
          <div className="mx-auto w-full max-w-6xl">{children}</div>
        </main>
      </div>
      <CommandPalette
        me={me.data}
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
      />
    </div>
  );
}
