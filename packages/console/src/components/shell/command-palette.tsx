"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAdminClient } from "@/api/context";
import type { Me } from "@/api/types";
import {
  AppsIcon,
  AuditIcon,
  ChannelsIcon,
  KeyIcon,
  MonitorIcon,
  MoonIcon,
  OverviewIcon,
  PushIcon,
  ShieldIcon,
  SunIcon,
  UsersIcon,
  WebhookIcon,
} from "@/components/icons";
import { type ThemePreference, useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandDialog,
  type CommandGroup,
} from "@/components/ui/command";
import { useCursorList } from "@/hooks/use-cursor-list";
import { usePermissions } from "@/hooks/use-me";
import { useSearchParam } from "@/hooks/use-search-param";
import { keys } from "@/lib/query-keys";
import { routes, type Section, toUrl } from "@/lib/routes";
import type { AdminAction } from "@/permissions";
import { strings } from "@/strings";
import { SWITCHABLE_SECTIONS } from "./application-switcher";

const PALETTE_SECTIONS: ReadonlyArray<{
  section: Section;
  label: string;
  action: AdminAction;
  Icon: typeof OverviewIcon;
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

const THEMES: ReadonlyArray<{
  value: ThemePreference;
  label: string;
  Icon: typeof SunIcon;
}> = [
  { value: "light", label: strings.theme.light, Icon: SunIcon },
  { value: "dark", label: strings.theme.dark, Icon: MoonIcon },
  { value: "system", label: strings.theme.system, Icon: MonitorIcon },
];

export function CommandPalette({
  me,
  open,
  onOpenChange,
}: {
  me: Me;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useAdminClient();
  const router = useRouter();
  const pathname = usePathname();
  const app = useSearchParam("app");
  const permissions = usePermissions(app);
  const { setTheme } = useTheme();
  const applications = useCursorList(
    [...keys.applications, "switcher"],
    (cursor, signal) =>
      client.listApplications({ cursor, limit: 100 }, { signal }),
    open,
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (
          !open &&
          typeof document !== "undefined" &&
          document.querySelector('[role="dialog"], [role="alertdialog"]') !==
            null
        ) {
          return;
        }
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  const navigate = (url: string) => {
    onOpenChange(false);
    router.push(url);
  };

  const currentSection = pathname.split("/")[1] ?? "";
  const switchTarget = SWITCHABLE_SECTIONS.has(currentSection)
    ? (currentSection as Section)
    : "application";

  const allowedSections =
    app !== undefined
      ? PALETTE_SECTIONS.filter(({ action }) => permissions.can(action))
      : [];

  const deployment: CommandGroup["items"] = [
    {
      label: strings.nav.applications,
      icon: <AppsIcon />,
      run: () => navigate(toUrl(routes.home())),
    },
  ];
  if (me.is_owner)
    deployment.push(
      {
        label: strings.nav.operators,
        icon: <ShieldIcon />,
        run: () => navigate(toUrl(routes.operators())),
      },
      {
        label: strings.nav.deploymentAudit,
        icon: <AuditIcon />,
        run: () => navigate(toUrl(routes.deploymentAudit())),
      },
    );
  const groups: CommandGroup[] = [
    {
      label: strings.nav.quickJumpGroupSection,
      items:
        app === undefined
          ? []
          : allowedSections.map(({ section, label, Icon }) => ({
              label,
              keywords: section + " " + app,
              icon: <Icon />,
              run: () => navigate(toUrl(routes.section(section, app))),
            })),
    },
    {
      label: strings.nav.quickJumpGroupApps,
      items: applications.items.map((item) => ({
        label: item.name,
        detail: item.id,
        icon: <AppsIcon />,
        run: () => navigate(toUrl(routes.section(switchTarget, item.id))),
      })),
    },
    { label: strings.nav.quickJumpGroupDeployment, items: deployment },
    {
      label: strings.nav.quickJumpGroupTheme,
      items: THEMES.map(({ value, label, Icon }) => ({
        label: strings.theme.label + ": " + label,
        icon: <Icon />,
        run: () => {
          setTheme(value);
          onOpenChange(false);
        },
      })),
    },
  ];
  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={strings.common.quickJump}
      footer={
        applications.hasNextPage ? (
          <div className="border-t p-1.5">
            <Button
              variant="ghost"
              size="sm"
              className="w-full"
              disabled={applications.isFetchingNextPage}
              onClick={() => void applications.fetchNextPage()}
            >
              {applications.isFetchingNextPage
                ? strings.common.loading
                : strings.common.loadMore}
            </Button>
          </div>
        ) : undefined
      }
    >
      <Command
        groups={groups}
        placeholder={strings.common.quickJump}
        empty={strings.common.quickJumpEmpty}
      />
    </CommandDialog>
  );
}
