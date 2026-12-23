"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useAdminClient } from "@/api/context";
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Command } from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { CreateApplicationDialog } from "@/features/applications/create-application-dialog";
import { useCursorList } from "@/hooks/use-cursor-list";
import { usePermissions } from "@/hooks/use-me";
import { keys } from "@/lib/query-keys";
import { routes, type Section, toUrl } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { strings } from "@/strings";

export const SWITCHABLE_SECTIONS: ReadonlySet<string> = new Set<Section>([
  "application",
  "api-keys",
  "webhooks",
  "push",
  "users",
  "channels",
  "audit",
]);

/** Searchable Application switcher; switching keeps the section, not the entity. */
export function ApplicationSwitcher({
  current,
  onNavigate,
}: {
  current: string | undefined;
  onNavigate?: () => void;
}) {
  const client = useAdminClient();
  const router = useRouter();
  const pathname = usePathname();
  const { isOwner } = usePermissions(undefined);
  const [open, setOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const applications = useCursorList(
    [...keys.applications, "switcher"],
    (cursor, signal) =>
      client.listApplications({ cursor, limit: 100 }, { signal }),
  );
  const items = applications.items;
  const currentApp = items.find((item) => item.id === current);
  const section = pathname.split("/")[1] ?? "";

  const go = (app: string) => {
    const target = SWITCHABLE_SECTIONS.has(section)
      ? (section as Section)
      : "application";
    setOpen(false);
    onNavigate?.();
    router.push(toUrl(routes.section(target, app)));
  };

  return (
    <div className="grid min-w-0 grid-cols-1 gap-2">
      <span className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {strings.nav.switchApplication}
      </span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              role="combobox"
              aria-expanded={open}
              aria-label={strings.nav.switchApplication}
              disabled={applications.isPending}
              className="h-auto min-h-11 w-full justify-between px-2.5 py-2 font-normal"
            >
              <span className="min-w-0 truncate text-left">
                {currentApp ? (
                  <span className="grid gap-0.5 truncate">
                    <span className="truncate font-medium text-foreground">
                      {currentApp.name}
                    </span>
                    <span className="truncate font-mono text-[11px] text-muted-foreground">
                      {currentApp.id}
                    </span>
                  </span>
                ) : current !== undefined ? (
                  <span className="font-mono text-xs">{current}</span>
                ) : (
                  <span className="text-muted-foreground">
                    {strings.nav.chooseApplication}
                  </span>
                )}
              </span>
              <ChevronsUpDownIcon className="ml-1 size-3.5 shrink-0 text-muted-foreground" />
            </Button>
          }
        />
        <PopoverContent className="w-64 p-0" align="start">
          <Command
            placeholder={strings.nav.searchApplications}
            empty={strings.nav.noMatchingApplications}
            groups={[
              {
                label: "",
                items: items.map((item) => ({
                  label: item.name,
                  detail: item.id,
                  icon: (
                    <CheckIcon
                      className={cn(item.id !== current && "opacity-0")}
                    />
                  ),
                  run: () => go(item.id),
                })),
              },
            ]}
          />
          {isOwner && (
            <div className="border-t p-1">
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={() => {
                  setOpen(false);
                  setCreateOpen(true);
                }}
              >
                <PlusIcon />
                {strings.applications.create}
              </Button>
            </div>
          )}
          {applications.hasNextPage && (
            <div className="border-t p-1">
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
          )}
        </PopoverContent>
      </Popover>
      {isOwner && (
        <CreateApplicationDialog
          open={createOpen}
          onOpenChange={setCreateOpen}
          hideTrigger
        />
      )}
    </div>
  );
}
