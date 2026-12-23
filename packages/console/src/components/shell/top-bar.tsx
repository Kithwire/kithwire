"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Fragment } from "react";
import { ChevronRightIcon, MenuIcon, SearchIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useSearchParam } from "@/hooks/use-search-param";
import { type Href, routes, type Section } from "@/lib/routes";
import { strings } from "@/strings";

interface Crumb {
  label: string;
  href?: Href;
  mono?: boolean;
}

const SECTION_LABELS: Record<Section, string> = {
  application: strings.nav.overview,
  "api-keys": strings.nav.apiKeys,
  webhooks: strings.nav.webhooks,
  push: strings.nav.push,
  users: strings.nav.users,
  channels: strings.nav.channels,
  conversation: strings.conversation.title,
  audit: strings.nav.audit,
};

function buildCrumbs(
  pathname: string,
  app: string | undefined,
  entityId: string | undefined,
): Crumb[] {
  if (pathname === "/" || pathname === "") {
    return [{ label: strings.nav.applications }];
  }
  if (pathname.startsWith("/operators")) {
    return [
      { label: strings.nav.deploymentSection, href: routes.home() },
      { label: strings.nav.operators },
    ];
  }
  if (pathname.startsWith("/deployment-audit")) {
    return [
      { label: strings.nav.deploymentSection, href: routes.home() },
      { label: strings.nav.deploymentAudit },
    ];
  }

  const segment = pathname.split("/")[1] as Section | undefined;
  const crumbs: Crumb[] = [
    { label: strings.nav.applications, href: routes.home() },
  ];
  if (!app) {
    if (segment && segment in SECTION_LABELS) {
      crumbs.push({ label: SECTION_LABELS[segment] });
    }
    return crumbs;
  }

  crumbs.push({
    label: app,
    href:
      segment === "application"
        ? undefined
        : routes.section("application", app),
    mono: true,
  });

  if (!segment || segment === "application") {
    crumbs.push({ label: strings.nav.overview });
    return crumbs;
  }

  if (segment === "conversation") {
    crumbs.push({
      label: strings.nav.channels,
      href: routes.section("channels", app),
    });
    if (entityId) {
      crumbs.push({
        label: entityId,
        href: routes.section("channels", app, entityId),
        mono: true,
      });
    }
    crumbs.push({ label: strings.conversation.title });
    return crumbs;
  }

  const sectionLabel = SECTION_LABELS[segment];
  if (sectionLabel) {
    crumbs.push({
      label: sectionLabel,
      href: entityId ? routes.section(segment, app) : undefined,
    });
  }
  if (entityId) {
    crumbs.push({ label: entityId, mono: true });
  }
  return crumbs;
}

export function TopBar({
  mobileOpen,
  onOpenMobile,
  onOpenPalette,
}: {
  mobileOpen: boolean;
  onOpenMobile: () => void;
  onOpenPalette: () => void;
}) {
  const pathname = usePathname();
  const app = useSearchParam("app");
  const entityId = useSearchParam("id");
  const crumbs = buildCrumbs(pathname, app, entityId);

  return (
    <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b bg-card/95 px-4 backdrop-blur-sm sm:px-8 lg:px-10">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          variant="ghost"
          size="icon"
          className="md:hidden"
          aria-expanded={mobileOpen}
          aria-label={strings.common.openMenu}
          onClick={onOpenMobile}
        >
          <MenuIcon />
        </Button>
        <nav
          aria-label={strings.nav.breadcrumbs}
          className="flex min-w-0 items-center gap-1 text-sm"
        >
          <ol className="flex min-w-0 items-center gap-1">
            {crumbs.map((crumb, index) => {
              const last = index === crumbs.length - 1;
              return (
                <Fragment key={`${crumb.label}-${index}`}>
                  {index > 0 && (
                    <li
                      aria-hidden="true"
                      className="hidden text-muted-foreground/60 sm:block"
                    >
                      <ChevronRightIcon className="size-3.5" />
                    </li>
                  )}
                  <li
                    className={
                      last
                        ? "min-w-0 truncate"
                        : "hidden min-w-0 truncate sm:block"
                    }
                  >
                    {crumb.href && !last ? (
                      <Link
                        href={crumb.href}
                        className={`block truncate text-muted-foreground transition-colors hover:text-foreground ${
                          crumb.mono ? "font-mono text-xs" : ""
                        }`}
                      >
                        {crumb.label}
                      </Link>
                    ) : (
                      <span
                        aria-current={last ? "page" : undefined}
                        className={`block truncate font-medium text-foreground ${
                          crumb.mono ? "font-mono text-xs" : ""
                        }`}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </li>
                </Fragment>
              );
            })}
          </ol>
        </nav>
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={strings.common.quickJump}
        onClick={onOpenPalette}
        className="h-8 shrink-0 gap-2 bg-sidebar px-2.5 text-[13px] font-normal sm:min-w-48 text-muted-foreground hover:text-foreground"
      >
        <SearchIcon className="size-3.5" />
        <span className="hidden sm:inline">{strings.common.quickJump}</span>
        <kbd className="pointer-events-none ml-auto hidden rounded border bg-card px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground sm:inline-block">
          ⌘K
        </kbd>
      </Button>
    </header>
  );
}
