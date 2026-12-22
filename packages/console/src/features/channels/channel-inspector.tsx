"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useAdminClient } from "@/api/context";
import type { Channel } from "@/api/types";
import { CopyIdButton } from "@/components/copy-field";
import { CloseIcon, OpenIcon } from "@/components/icons";
import { IdentityMark } from "@/components/identity-mark";
import { ErrorState, LoadingRows } from "@/components/states";
import { Button, buttonVariants } from "@/components/ui/button";
import { useCursorList } from "@/hooks/use-cursor-list";
import { usePermissions } from "@/hooks/use-me";
import { formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";
import { ChannelStatusBadge } from "./channel-status-badge";

export function channelName(channel: Channel) {
  const name = channel.metadata?.name;
  return typeof name === "string" && name.trim() ? name.trim() : channel.id;
}

function MemberPreview({ app, id }: { app: string; id: string }) {
  const client = useAdminClient();
  const list = useCursorList(keys.participants(app, id), (cursor, signal) =>
    client.participants(app, id, { cursor }, { signal }),
  );
  if (list.isPending) return <LoadingRows rows={2} />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  const members = list.items.filter((item) => item.left_at === null);
  return (
    <section className="border-t pt-4">
      <h3 className="mb-3 text-sm font-medium">
        {strings.channels.participants}{" "}
        <span className="ml-1 text-xs text-muted-foreground">
          {members.length}
          {list.hasNextPage ? "+" : ""}
        </span>
      </h3>
      {members.length === 0 && !list.hasNextPage && (
        <p className="text-sm text-muted-foreground">
          {strings.channels.participantsEmpty}
        </p>
      )}
      <ul className="grid gap-3">
        {members.slice(0, 4).map((member) => (
          <li
            key={member.user_id}
            className="flex items-center gap-2 text-[13px]"
          >
            <IdentityMark
              name={member.user_id}
              id={member.user_id}
              className="size-7"
            />
            <span className="min-w-0 flex-1 truncate" title={member.user_id}>
              {member.user_id}
            </span>
            <span className="max-w-[40%] truncate text-xs text-muted-foreground">
              {member.is_admin ? strings.channels.channelAdmin : member.role}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// The list and inspector only fetch channel metadata and membership. Reading
// message content is a separate, explicit, audited navigation.
export function ChannelInspector({
  app,
  channel,
  close,
}: {
  app: string;
  channel: Channel;
  close: () => void;
}) {
  const permissions = usePermissions(app);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <aside
      aria-label={strings.channels.details}
      className="min-w-0 rounded-xl border bg-card p-4 shadow-panel sm:p-5 xl:sticky xl:top-20"
    >
      <div className="flex items-center justify-between gap-2">
        <ChannelStatusBadge status={channel.status} />
        <Button
          variant="ghost"
          size="icon"
          aria-label={strings.common.close}
          className="size-8 text-muted-foreground"
          onClick={close}
        >
          <CloseIcon />
        </Button>
      </div>
      <h2
        ref={heading}
        tabIndex={-1}
        className="mt-2 text-xl font-semibold tracking-tight [overflow-wrap:anywhere] outline-none"
      >
        {channelName(channel)}
      </h2>
      <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
        <code className="min-w-0 truncate" title={channel.id}>
          {channel.id}
        </code>
        <CopyIdButton value={channel.id} label={strings.channels.id} />
      </div>
      <div className="mt-4 grid gap-2">
        {permissions.can("messages.read") && (
          <Link
            className={buttonVariants()}
            href={routes.section("conversation", app, channel.id)}
          >
            {strings.channels.viewConversation}
            <OpenIcon />
          </Link>
        )}
        <Link
          className={buttonVariants({ variant: "outline" })}
          href={routes.section("channels", app, channel.id)}
        >
          {strings.channels.openDetails}
        </Link>
      </div>
      <dl className="my-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-3 border-t pt-5 text-xs [&>dd]:text-right [&>dd]:[overflow-wrap:anywhere] [&>dt]:text-muted-foreground">
        <dt>{strings.channels.type}</dt>
        <dd>{channel.type}</dd>
        <dt>{strings.channels.lastActivity}</dt>
        <dd>
          {channel.last_message_at
            ? formatDateTime(channel.last_message_at)
            : strings.channels.noActivity}
        </dd>
        <dt>{strings.channels.created}</dt>
        <dd>{formatDateTime(channel.created_at)}</dd>
      </dl>
      <MemberPreview app={app} id={channel.id} />
    </aside>
  );
}
