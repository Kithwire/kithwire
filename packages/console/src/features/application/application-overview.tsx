"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronDown } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import {
  type ComponentType,
  type ReactNode,
  type SVGProps,
  useState,
} from "react";
import type { AuditEvent } from "@/api/types";
import { AuditEventInspector } from "@/features/audit/audit-event-inspector";
import { Button } from "@/components/ui/button";
import { IdentityMark } from "@/components/identity-mark";
import { useAdminClient } from "@/api/context";
import { ApplicationGate } from "@/components/application-gate";
import { CopyIdButton } from "@/components/copy-field";
import {
  AuditIcon,
  OpenIcon,
  ChannelsIcon,
  CodeIcon,
  KeyIcon,
  UsersIcon,
  WebhookIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Permissions } from "@/hooks/use-me";
import { formatDateTime, isPast } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { type Href, routes } from "@/lib/routes";
import { strings } from "@/strings";
import { PolicyEditor } from "./policy-editor";
import { SettingsForm } from "./settings-form";

const APPLICATION_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function UnavailableValue() {
  return (
    <span className="text-sm font-normal text-muted-foreground">
      {strings.settings.kpiUnavailable}
    </span>
  );
}

function formatPartialSubtext(
  matching: number,
  label: string,
  loaded: number,
  hasMore: boolean,
): string {
  return hasMore
    ? `${matching} ${label} ${strings.settings.kpiInFirst} ${loaded}`
    : `${matching} ${label}`;
}

function SummaryCard({
  title,
  value,
  subtext,
  href,
  icon: Icon,
  tone,
  loading,
}: {
  title: string;
  value: ReactNode;
  subtext?: ReactNode;
  href: Href;
  tone: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  loading?: boolean;
}) {
  return (
    <Link
      href={href}
      className="group min-w-0 rounded-lg p-3 transition-colors hover:bg-sidebar sm:p-4"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <span
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-lg",
            tone,
          )}
        >
          <Icon aria-hidden="true" className="size-4" />
        </span>
        {title}
        <OpenIcon
          aria-hidden="true"
          className="ml-auto hidden size-4 text-muted-foreground transition-colors group-hover:text-primary xl:block"
        />
      </div>
      {loading ? (
        <div className="mt-3 grid gap-2">
          <Skeleton className="h-7 w-16" />
          <Skeleton className="h-3.5 w-24" />
        </div>
      ) : (
        <div className="mt-3 grid gap-0.5">
          <div className="tabular-nums text-[1.7rem] font-semibold tracking-[-0.04em] text-foreground">
            {value}
          </div>
          {subtext && (
            <div className="text-xs text-muted-foreground">{subtext}</div>
          )}
        </div>
      )}
    </Link>
  );
}

function ApiKeysSummary({ app }: { app: string }) {
  const client = useAdminClient();
  const query = useQuery({
    queryKey: [...keys.apiKeys(app), "summary"],
    queryFn: ({ signal }) =>
      client.listApiKeys(app, { limit: 100 }, { signal }),
  });
  const items = query.data?.items ?? [];
  const hasMore = query.data?.next_cursor !== null && query.data !== undefined;
  const active = items.filter(
    (item) => item.revoked_at === null && !isPast(item.expires_at),
  ).length;
  return (
    <SummaryCard
      title={strings.settings.kpiApiKeys}
      value={
        query.isError ? (
          <UnavailableValue />
        ) : query.data ? (
          `${items.length}${hasMore ? "+" : ""}`
        ) : (
          "—"
        )
      }
      subtext={
        query.data
          ? formatPartialSubtext(
              active,
              strings.apiKeys.active.toLowerCase(),
              items.length,
              hasMore,
            )
          : undefined
      }
      href={routes.section("api-keys", app)}
      icon={KeyIcon}
      tone="bg-status-warning-bg text-status-warning-fg"
      loading={query.isPending}
    />
  );
}

function WebhooksSummary({ app }: { app: string }) {
  const client = useAdminClient();
  const query = useQuery({
    queryKey: keys.webhooks(app),
    queryFn: ({ signal }) => client.listWebhooks(app, { signal }),
  });
  const items = query.data?.items ?? [];
  const hasMore = query.data?.next_cursor !== null && query.data !== undefined;
  const enabled = items.filter((item) => item.enabled).length;
  return (
    <SummaryCard
      title={strings.settings.kpiWebhooks}
      value={
        query.isError ? (
          <UnavailableValue />
        ) : query.data ? (
          `${items.length}${hasMore ? "+" : ""}`
        ) : (
          "—"
        )
      }
      subtext={
        query.data
          ? formatPartialSubtext(
              enabled,
              strings.webhooks.enabled.toLowerCase(),
              items.length,
              hasMore,
            )
          : undefined
      }
      href={routes.section("webhooks", app)}
      icon={WebhookIcon}
      tone="bg-status-destructive-bg text-status-destructive-fg"
      loading={query.isPending}
    />
  );
}

function UsersSummary({ app }: { app: string }) {
  const client = useAdminClient();
  const query = useQuery({
    queryKey: [...keys.users(app), "summary"],
    queryFn: ({ signal }) => client.listUsers(app, { limit: 100 }, { signal }),
  });
  const items = query.data?.items ?? [];
  const hasMore = query.data?.next_cursor !== null && query.data !== undefined;
  const active = items.filter((item) => item.status === "active").length;
  return (
    <SummaryCard
      title={strings.settings.kpiUsers}
      value={
        query.isError ? (
          <UnavailableValue />
        ) : query.data ? (
          `${items.length}${hasMore ? "+" : ""}`
        ) : (
          "—"
        )
      }
      subtext={
        query.data
          ? formatPartialSubtext(
              active,
              strings.users.statuses.active.toLowerCase(),
              items.length,
              hasMore,
            )
          : undefined
      }
      href={routes.section("users", app)}
      icon={UsersIcon}
      tone="bg-status-info-bg text-status-info-fg"
      loading={query.isPending}
    />
  );
}

function ChannelsSummary({ app }: { app: string }) {
  const client = useAdminClient();
  const query = useQuery({
    queryKey: [...keys.channels(app), "summary"],
    queryFn: ({ signal }) =>
      client.listChannels(app, { limit: 100 }, { signal }),
  });
  const items = query.data?.items ?? [];
  const hasMore = query.data?.next_cursor !== null && query.data !== undefined;
  const active = items.filter((item) => item.status === "active").length;
  return (
    <SummaryCard
      title={strings.settings.kpiChannels}
      value={
        query.isError ? (
          <UnavailableValue />
        ) : query.data ? (
          `${items.length}${hasMore ? "+" : ""}`
        ) : (
          "—"
        )
      }
      subtext={
        query.data
          ? formatPartialSubtext(
              active,
              strings.channels.statuses.active.toLowerCase(),
              items.length,
              hasMore,
            )
          : undefined
      }
      href={routes.section("channels", app)}
      icon={ChannelsIcon}
      tone="bg-status-success-bg text-status-success-fg"
      loading={query.isPending}
    />
  );
}

function AuditSummary({ app }: { app: string }) {
  const client = useAdminClient();
  const query = useQuery({
    queryKey: [...keys.audit(app), "summary"],
    queryFn: ({ signal }) => client.auditEvents(app, { limit: 5 }, { signal }),
  });
  const events = query.data?.items ?? [];
  const [inspected, inspect] = useState<AuditEvent | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2.5">
          <AuditIcon aria-hidden="true" className="size-4 text-primary" />
          {strings.settings.kpiAudit}
        </CardTitle>
        <Link
          className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline"
          href={routes.section("audit", app)}
        >
          {strings.settings.allEvents}
          <OpenIcon aria-hidden="true" className="size-4" />
        </Link>
      </CardHeader>
      {query.isPending ? (
        <CardContent className="grid gap-4">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-3/4" />
        </CardContent>
      ) : query.isError || events.length === 0 ? (
        <CardContent className="text-sm text-muted-foreground">
          {query.isError ? <UnavailableValue /> : strings.settings.kpiNoAudit}
        </CardContent>
      ) : (
        <ul className="divide-y px-2">
          {events.map((event) => (
            <li key={event.id}>
              <Button
                variant="ghost"
                aria-label={strings.audit.inspect + " " + event.action}
                onClick={() => inspect(event)}
                className="h-auto w-full justify-start gap-3 whitespace-normal rounded-lg px-3 py-3 text-left hover:bg-sidebar motion-safe:active:scale-100"
              >
                {event.actor_id && (
                  <IdentityMark
                    className="hidden sm:inline-grid"
                    id={event.actor_id}
                    name={event.actor_id}
                  />
                )}
                <span className="grid min-w-0 flex-1 grid-cols-1 gap-0.5">
                  <code className="text-[13px] font-medium [overflow-wrap:anywhere]">
                    {event.action}
                  </code>
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs font-normal text-muted-foreground">
                    {event.actor_type && (
                      <>
                        <span className="min-w-0 max-w-full truncate">
                          {strings.audit.actorTypes[event.actor_type]}{" "}
                          {event.actor_id}
                        </span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    <time dateTime={event.at} className="tabular-nums">
                      {formatDateTime(event.at)}
                    </time>
                  </span>
                </span>
                <Badge
                  variant={
                    event.decision === "allow" ? "success" : "destructive"
                  }
                >
                  {strings.audit.decisions[event.decision]}
                </Badge>
                <OpenIcon className="hidden text-muted-foreground sm:inline-block" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AuditEventInspector event={inspected} onClose={() => inspect(null)} />
    </Card>
  );
}

// Only the fixed Quick Start example is highlighted. Keep the DOM text identical
// to the clipboard value and let React escape each piece.
function ExampleCode({ snippet }: { snippet: string }) {
  const parts = snippet.split(
    /(\/\/[^\n]*|"[^"]*"|`[^`]*`|\b(?:import|from|async|function|const|await|if|throw|new|return|export)\b)/g,
  );
  return (
    <pre
      tabIndex={0}
      aria-label={strings.settings.quickStartTitle}
      className="dark max-h-72 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-lg border bg-background p-4 font-mono text-[13px] leading-[1.7] text-foreground [color-scheme:dark]"
    >
      <code>
        {parts.map((part, index) => {
          if (index % 2 === 0) return part;
          const tone = part.startsWith("//")
            ? "text-muted-foreground"
            : part.startsWith('"') || part.startsWith("`")
              ? "text-status-success-fg"
              : "text-primary";
          return (
            <span key={index} className={tone}>
              {part}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

function QuickStartCard({ appId }: { appId: string | undefined }) {
  const safeAppId =
    appId !== undefined && APPLICATION_ID_PATTERN.test(appId)
      ? appId
      : ":applicationId";
  const snippet = `import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

// Issue a session token on your backend via:
// POST /admin/v1/applications/${safeAppId}/users/:userId/session-tokens
async function getSessionToken(): Promise<string> {
  const response = await fetch("/api/chat-session", { method: "POST" });
  if (!response.ok) throw new Error(\`No chat session: \${response.status}\`);
  return (await response.json()).token;
}

const client = createKithwireClient({
  url: "https://chat.example.com", // gateway HTTP(S) origin (no /chat/v1 or /ws)
  getToken: getSessionToken,
});

export function Chat({ userId, channelId }: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={userId}>
      <KithwireChannel channelId={channelId} />
    </KithwireChatProvider>
  );
}`;

  return (
    <Collapsible.Root className="rounded-xl border bg-card shadow-panel">
      <Collapsible.Trigger className="group flex w-full cursor-pointer items-center gap-2 rounded-xl px-5 py-4 text-left text-sm font-medium hover:bg-sidebar">
        <CodeIcon className="size-4 text-primary" />
        {strings.settings.quickStartTitle}
        <ChevronDown className="ml-auto size-4 text-muted-foreground group-data-[panel-open]:rotate-180" />
      </Collapsible.Trigger>
      <Collapsible.Panel keepMounted>
        <CardContent className="grid grid-cols-1 gap-4 border-t">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm text-muted-foreground">
              {strings.settings.quickStartDescription}
            </p>
            <CopyIdButton
              value={snippet}
              label={strings.settings.quickStartTitle}
            />
          </div>
          <ExampleCode snippet={snippet} />
        </CardContent>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
function OverviewContent({
  app,
  permissions,
}: {
  app: string;
  permissions: Permissions;
}) {
  const client = useAdminClient();
  const [tab, setTab] = useState("overview");
  const [visited, setVisited] = useState<ReadonlySet<string>>(
    () => new Set(["overview"]),
  );
  const application = useQuery({
    queryKey: keys.application(app),
    queryFn: ({ signal }) => client.application(app, { signal }),
  });

  const onTabChange = (next: string) => {
    setTab(next);
    setVisited((prev) => (prev.has(next) ? prev : new Set(prev).add(next)));
  };

  const canKeys = permissions.can("api_keys.manage");
  const canWebhooks = permissions.can("webhooks.manage");
  const canUsers = permissions.can("users.read");
  const canChannels = permissions.can("channels.read");
  const canAudit = permissions.can("audit.read");
  const hasAnyKpi = canKeys || canWebhooks || canUsers || canChannels;

  return (
    <>
      <div className="flex items-center justify-between gap-6">
        <PageHeader
          className="mb-0"
          title={application.data?.name ?? strings.settings.title}
          description={
            <span className="inline-flex max-w-full items-center gap-1.5 font-mono text-xs">
              <span className="min-w-0">{app}</span>
              <CopyIdButton value={app} label={strings.applications.id} />
            </span>
          }
        />
      </div>
      <Tabs className="mt-3" value={tab} onValueChange={onTabChange}>
        <TabsList>
          <TabsTrigger value="overview">
            {strings.settings.tabs.overview}
          </TabsTrigger>
          <TabsTrigger value="settings">
            {strings.settings.tabs.settings}
          </TabsTrigger>
          <TabsTrigger value="policy">
            {strings.settings.tabs.policy}
          </TabsTrigger>
        </TabsList>
        <TabsContent
          value="overview"
          keepMounted
          className="grid grid-cols-1 gap-5 [&[hidden]]:hidden"
        >
          {hasAnyKpi && (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8rem),1fr))] gap-1 rounded-xl border bg-card p-1 shadow-panel [overflow-wrap:anywhere] lg:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
              {canUsers && <UsersSummary app={app} />}
              {canChannels && <ChannelsSummary app={app} />}
              {canKeys && <ApiKeysSummary app={app} />}
              {canWebhooks && <WebhooksSummary app={app} />}
            </div>
          )}
          {canAudit && <AuditSummary app={app} />}
          <QuickStartCard appId={application.data?.id} />
        </TabsContent>
        <TabsContent
          value="settings"
          keepMounted
          className="[&[hidden]]:hidden"
        >
          {visited.has("settings") && (
            <SettingsForm
              app={app}
              canWrite={permissions.can("application.write")}
            />
          )}
        </TabsContent>
        <TabsContent value="policy" keepMounted className="[&[hidden]]:hidden">
          {visited.has("policy") && (
            <PolicyEditor
              app={app}
              canWrite={permissions.can("policy.write")}
            />
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}

export function ApplicationOverview() {
  return (
    <ApplicationGate action="application.read">
      {(app, permissions) => (
        <OverviewContent key={app} app={app} permissions={permissions} />
      )}
    </ApplicationGate>
  );
}
