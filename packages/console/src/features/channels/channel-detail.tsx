"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useAdminClient } from "@/api/context";
import { AdminApiError } from "@/api/errors";
import { CopyIdButton } from "@/components/copy-field";
import { ArrowLeftIcon, ChannelsIcon } from "@/components/icons";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { buttonVariants } from "@/components/ui/button";
import type { Permissions } from "@/hooks/use-me";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { channelName } from "./channel-inspector";
import { ChannelSettings } from "./channel-settings";
import { ParticipantsPanel } from "./participants-panel";

export function ChannelDetail({
  app,
  channelId,
  permissions,
}: {
  app: string;
  channelId: string;
  permissions: Permissions;
}) {
  const client = useAdminClient();
  const channel = useQuery({
    queryKey: keys.channel(app, channelId),
    queryFn: ({ signal }) => client.channel(app, channelId, { signal }),
  });
  if (channel.isPending) return <LoadingRows />;
  if (channel.error instanceof AdminApiError && channel.error.status === 404)
    return (
      <EmptyState icon={ChannelsIcon}>{strings.channels.notFound}</EmptyState>
    );
  if (channel.isError)
    return (
      <ErrorState error={channel.error} onRetry={() => channel.refetch()} />
    );
  return (
    <>
      <Link
        className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        href={routes.section("channels", app)}
      >
        <ArrowLeftIcon className="size-3.5" />
        {strings.channels.title}
      </Link>
      <PageHeader
        title={channelName(channel.data)}
        description={
          <span className="inline-flex items-center gap-1 font-mono text-xs">
            {channel.data.id}
            <CopyIdButton value={channel.data.id} label={strings.channels.id} />
          </span>
        }
        actions={
          permissions.can("messages.read") && (
            <Link
              className={buttonVariants({})}
              href={routes.section("conversation", app, channelId)}
            >
              {strings.channels.viewConversation}
            </Link>
          )
        }
      />
      <div className="grid gap-6">
        <ChannelSettings
          app={app}
          channel={channel.data}
          canWrite={permissions.can("channels.write")}
        />
        <ParticipantsPanel
          app={app}
          channelId={channelId}
          permissions={permissions}
        />
      </div>
    </>
  );
}
