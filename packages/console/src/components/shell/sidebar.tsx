"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ComponentType, SVGProps } from "react";
import type { Me } from "@/api/types";
import {
  AppsIcon,
  AuditIcon,
  ChannelsIcon,
  KeyIcon,
  OverviewIcon,
  PushIcon,
  KithwireMark,
  ShieldIcon,
  UsersIcon,
  WebhookIcon,
} from "@/components/icons";
import { ThemeToggle } from "@/components/theme-provider";
import { IdentityMark } from "@/components/identity-mark";
import { usePermissions } from "@/hooks/use-me";
import { useSearchParam } from "@/hooks/use-search-param";
import { type Href, routes, type Section } from "@/lib/routes";
import { cn } from "@/lib/utils";
import type { AdminAction } from "@/permissions";
import { strings } from "@/strings";
import { ApplicationSwitcher } from "./application-switcher";
import { SignOutButton } from "./sign-out-button";

type NavIcon = ComponentType<SVGProps<SVGSVGElement>>;

const SECTIONS: ReadonlyArray<{
  section: Section;
  label: string;
  action: AdminAction;
  Icon: NavIcon;
}> = [
  {
    section: "application",
    label: strings.nav.overview,
    action: "application.read",
    Icon: OverviewIcon,
  },
  {
    section: "api-keys",
    label: strings.nav.apiKeys,
    action: "api_keys.manage",
    Icon: KeyIcon,
  },
  {
    section: "webhooks",
    label: strings.nav.webhooks,
    action: "webhooks.manage",
    Icon: WebhookIcon,
  },
  {
    section: "push",
    label: strings.nav.push,
    action: "push.manage",
    Icon: PushIcon,
  },
  {
    section: "users",
    label: strings.nav.users,
    action: "users.read",
    Icon: UsersIcon,
  },
  {
    section: "channels",
    label: strings.nav.channels,
    action: "channels.read",
    Icon: ChannelsIcon,
  },
  {
    section: "audit",
    label: strings.nav.audit,
    action: "audit.read",
    Icon: AuditIcon,
  },
];

function NavLink({
  href,
  active,
  Icon,
  onNavigate,
  children,
}: {
  href: Href;
  active: boolean;
  Icon: NavIcon;
  onNavigate?: () => void;
  children: string;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        active && "bg-accent font-semibold text-primary hover:text-primary",
      )}
    >
      <Icon className="size-4 shrink-0" />
      <span className="truncate">{children}</span>
    </Link>
  );
}

function ApplicationNav({
  app,
  pathname,
  onNavigate,
}: {
  app: string;
  pathname: string;
  onNavigate?: () => void;
}) {
  const permissions = usePermissions(app);
  const active = (section: Section) =>
    pathname.startsWith(`/${section}`) ||
    (section === "channels" && pathname.startsWith("/conversation"));
  return (
    <nav className="grid gap-0.5" aria-label={strings.nav.switchApplication}>
      {SECTIONS.filter(({ action }) => permissions.can(action)).map(
        ({ section, label, Icon }) => (
          <NavLink
            key={section}
            href={routes.section(section, app)}
            active={active(section)}
            Icon={Icon}
            onNavigate={onNavigate}
          >
            {label}
          </NavLink>
        ),
      )}
    </nav>
  );
}

function OperatorFooter({ me }: { me: Me }) {
  const hasDistinctName = Boolean(me.name && me.name !== me.email);
  return (
    <div className="mt-auto grid grid-cols-1 gap-4 border-t p-4">
      <div className="flex items-center gap-2.5">
        <IdentityMark
          id={me.id}
          name={me.name || me.email}
          className="size-9 bg-accent text-primary"
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">
            {me.name || me.email}
          </p>
          {hasDistinctName && (
            <p className="truncate text-xs text-muted-foreground">{me.email}</p>
          )}
          {me.is_owner && (
            <p className="text-xs font-medium text-primary">
              {strings.nav.owner}
            </p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <ThemeToggle />
        <SignOutButton />
      </div>
    </div>
  );
}

export function Sidebar({
  me,
  onNavigate,
  className,
}: {
  me: Me;
  onNavigate?: () => void;
  className?: string;
}) {
  const pathname = usePathname();
  const app = useSearchParam("app");
  return (
    <aside
      className={cn(
        "sticky top-0 flex h-dvh w-60 shrink-0 flex-col border-r bg-sidebar",
        className,
      )}
    >
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-5">
        <Link
          href={routes.home()}
          onClick={onNavigate}
          className="flex items-center gap-2.5 text-base font-semibold tracking-[-0.035em] text-foreground hover:opacity-90"
        >
          <KithwireMark />
          <span>{strings.product}</span>
        </Link>
      </div>
      <div className="grid flex-1 grid-cols-1 content-start gap-5 overflow-y-auto px-3 py-4">
        <ApplicationSwitcher current={app} onNavigate={onNavigate} />
        {app !== undefined && (
          <ApplicationNav
            app={app}
            pathname={pathname}
            onNavigate={onNavigate}
          />
        )}
        <div className="grid gap-2 border-t pt-5">
          <span className="px-2.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
            {strings.nav.deploymentSection}
          </span>
          <nav className="grid gap-0.5" aria-label={strings.product}>
            <NavLink
              href={routes.home()}
              active={pathname === "/"}
              Icon={AppsIcon}
              onNavigate={onNavigate}
            >
              {strings.nav.applications}
            </NavLink>
            {me.is_owner && (
              <>
                <NavLink
                  href={routes.operators()}
                  active={pathname.startsWith("/operators")}
                  Icon={ShieldIcon}
                  onNavigate={onNavigate}
                >
                  {strings.nav.operators}
                </NavLink>
                <NavLink
                  href={routes.deploymentAudit()}
                  active={pathname.startsWith("/deployment-audit")}
                  Icon={AuditIcon}
                  onNavigate={onNavigate}
                >
                  {strings.nav.deploymentAudit}
                </NavLink>
              </>
            )}
          </nav>
        </div>
      </div>
      <OperatorFooter me={me} />
    </aside>
  );
}
