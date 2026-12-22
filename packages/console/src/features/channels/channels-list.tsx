"use client";

import { Hash, UserRound, MessagesSquare } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useState, useRef } from "react";
import { useAdminClient } from "@/api/context";
import {
  CHANNEL_STATUSES,
  type Channel,
  type ChannelSort,
  type ChannelStatus,
} from "@/api/types";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { ChannelInspector, channelName } from "./channel-inspector";
import { ChannelsIcon, SearchIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

import { useCursorList } from "@/hooks/use-cursor-list";
import { useReplaceSearchParams } from "@/hooks/use-search-param";
import { formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

const ALL_STATUS = "__all__";

interface Filters {
  type: string;
  status?: ChannelStatus;
  sort: ChannelSort;
}

const parseStatus = (raw: string | null): ChannelStatus | undefined =>
  raw === "active" || raw === "ended" || raw === "archived" ? raw : undefined;

const parseSort = (raw: string | null): ChannelSort =>
  raw === "created" ? "created" : "last_activity";

const dateLabel = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});
const timeLabel = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
function compactDate(timestamp: string) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return timestamp;
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return timeLabel.format(date);
  return date.getFullYear() === now.getFullYear()
    ? dateLabel.format(date)
    : date.toLocaleDateString();
}

function ChannelRow({
  row,
  sort,
  selected,
  onSelect,
}: {
  row: Channel;
  sort: ChannelSort;
  selected: boolean;
  onSelect: (button: HTMLButtonElement) => void;
}) {
  const Icon =
    row.type === "direct"
      ? UserRound
      : row.type === "group"
        ? Hash
        : MessagesSquare;
  const date = sort === "created" ? row.created_at : row.last_message_at;
  return (
    <li className="min-w-0">
      <Button
        variant="ghost"
        aria-pressed={selected}
        className="grid h-auto w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-lg px-3 py-3 text-left font-normal hover:bg-muted/60 aria-pressed:bg-accent motion-safe:active:scale-100"
        onClick={(event) => onSelect(event.currentTarget)}
      >
        <span className="row-span-2 grid size-8 place-items-center rounded-lg border bg-card text-muted-foreground">
          <Icon />
        </span>
        <span className="truncate text-sm font-medium">{channelName(row)}</span>
        <span
          className={cn(
            "inline-flex items-center justify-end gap-1.5 text-xs",
            row.status === "active"
              ? "text-status-success-fg"
              : "text-muted-foreground",
          )}
        >
          <span className="size-1.5 rounded-full bg-current" />
          {strings.channels.statuses[row.status]}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {row.type}
          {row.id !== channelName(row) && (
            <span className="ml-2 font-mono text-[11px]">{row.id}</span>
          )}
        </span>
        <time
          dateTime={date ?? undefined}
          title={date ? formatDateTime(date) : undefined}
          className="max-w-28 truncate text-right text-[11px] tabular-nums text-muted-foreground"
        >
          {date ? compactDate(date) : strings.channels.noActivity}
        </time>
      </Button>
    </li>
  );
}
function ChannelFilters({
  filters,
  updateFilters,
}: {
  filters: Filters;
  updateFilters: (filters: Filters) => void;
}) {
  const [typeDraft, setTypeDraft] = useState(filters.type);
  const apply = (event: FormEvent) => {
    event.preventDefault();
    updateFilters({ ...filters, type: typeDraft.trim() });
  };

  const hasFilters = filters.type !== "" || filters.status !== undefined;
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-b bg-sidebar/50 px-3 py-3 sm:px-5"
      onSubmit={apply}
    >
      <Input
        className="h-8 min-w-24 flex-1 basis-28 sm:max-w-44"
        aria-label={strings.channels.type}
        placeholder={strings.channels.typePlaceholder}
        value={typeDraft}
        onChange={(event) => {
          const next = event.target.value;
          setTypeDraft(next);
          if (next === "" && filters.type !== "")
            updateFilters({ ...filters, type: "" });
        }}
      />
      <Button type="submit" variant="outline" size="sm">
        {strings.common.search}
      </Button>
      {hasFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setTypeDraft("");
            updateFilters({ type: "", sort: filters.sort });
          }}
        >
          {strings.common.clearFilters}
        </Button>
      )}
      <Select
        items={{
          last_activity: strings.channels.lastActivity,
          created: strings.channels.created,
        }}
        value={filters.sort}
        onValueChange={(value) =>
          updateFilters({ ...filters, sort: value as ChannelSort })
        }
      >
        <SelectTrigger
          aria-label={strings.channels.sort}
          className="h-8 text-xs sm:ml-auto"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="last_activity">
            {strings.channels.lastActivity}
          </SelectItem>
          <SelectItem value="created">{strings.channels.created}</SelectItem>
        </SelectContent>
      </Select>
    </form>
  );
}

function ChannelSearch({
  query,
  change,
  count,
  hasMore,
}: {
  query: string;
  change: (value: string) => void;
  count: number | undefined;
  hasMore: boolean;
}) {
  return (
    <PageHeader
      title={
        <>
          {strings.channels.title}{" "}
          {count !== undefined && (
            <span className="ml-1 inline-flex rounded-md bg-secondary px-2 py-0.5 align-middle text-xs font-medium tracking-normal text-muted-foreground">
              {count}
              {hasMore ? "+" : ""}
            </span>
          )}
        </>
      }
      actions={
        <div className="relative w-full sm:w-60">
          <SearchIcon className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input
            type="search"
            className="pl-9"
            value={query}
            placeholder={strings.channels.find}
            aria-label={strings.channels.find}
            onChange={(e) => {
              change(e.target.value);
            }}
          />
        </div>
      }
    />
  );
}

function ChannelsListContent({ app }: { app: string }) {
  const searchParams = useSearchParams();
  const replaceParams = useReplaceSearchParams();
  const filters: Filters = {
    type: searchParams.get("type") ?? "",
    status: parseStatus(searchParams.get("status")),
    sort: parseSort(searchParams.get("sort")),
  };

  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const hasFilters = filters.type !== "" || filters.status !== undefined;

  const updateFilters = (next: Filters) => {
    setSelected(undefined);
    replaceParams({
      type: next.type || undefined,
      status: next.status,
      sort: next.sort === "last_activity" ? undefined : next.sort,
    });
  };

  const clearFilters = () => {
    updateFilters({ type: "", sort: filters.sort });
  };

  const client = useAdminClient();
  const list = useCursorList(
    [...keys.channels(app), filters.type, filters.status ?? "", filters.sort],
    (cursor, signal) =>
      client.listChannels(app, { ...filters, cursor }, { signal }),
  );

  const trigger = useRef<HTMLButtonElement | null>(null);
  const needle = query.trim().toLowerCase();
  const rows = list.items.filter((channel) =>
    [channelName(channel), channel.id, channel.type].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
  const channel = rows.find((row) => row.id === selected);
  const close = () => {
    setSelected(undefined);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const tab = filters.status ?? ALL_STATUS;
  return (
    <>
      <ChannelSearch
        query={query}
        change={(value) => {
          setQuery(value);
          setSelected(undefined);
        }}
        count={list.isPending || list.isError ? undefined : rows.length}
        hasMore={list.hasNextPage}
      />
      <div
        className={cn(
          "grid grid-cols-1 items-start gap-4",
          channel && "xl:grid-cols-[minmax(0,1fr)_minmax(18rem,33%)]",
        )}
      >
        <Card className={cn(channel && "hidden xl:block")}>
          <Tabs
            value={tab}
            onValueChange={(value) =>
              updateFilters({ ...filters, status: parseStatus(String(value)) })
            }
          >
            <TabsList
              aria-label={strings.channels.status}
              className="gap-x-3 px-3 sm:px-5 max-sm:[&_button]:text-xs"
            >
              <TabsTrigger value={ALL_STATUS}>{strings.common.all}</TabsTrigger>
              {CHANNEL_STATUSES.map((status) => (
                <TabsTrigger key={status} value={status}>
                  {strings.channels.statuses[status]}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value={tab} className="mt-0">
              <ChannelFilters
                key={filters.type}
                filters={filters}
                updateFilters={updateFilters}
              />
              {list.isPending ? (
                <LoadingRows />
              ) : list.isError ? (
                <ErrorState error={list.error} onRetry={() => list.refetch()} />
              ) : rows.length === 0 ? (
                <EmptyState
                  icon={ChannelsIcon}
                  action={
                    hasFilters || needle ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setQuery("");
                          clearFilters();
                        }}
                      >
                        {strings.common.clearFilters}
                      </Button>
                    ) : undefined
                  }
                >
                  {needle
                    ? strings.channels.noMatch
                    : hasFilters
                      ? strings.channels.emptyFiltered
                      : strings.channels.empty}
                </EmptyState>
              ) : (
                <ul className="grid gap-0.5 p-2">
                  {rows.map((row) => (
                    <ChannelRow
                      key={row.id}
                      row={row}
                      sort={filters.sort}
                      selected={selected === row.id}
                      onSelect={(button) => {
                        trigger.current = button;
                        setSelected(selected === row.id ? undefined : row.id);
                      }}
                    />
                  ))}
                </ul>
              )}
              <LoadMore {...list} />
            </TabsContent>
          </Tabs>
        </Card>
        {channel && (
          <ChannelInspector
            key={channel.id}
            channel={channel}
            app={app}
            close={close}
          />
        )}
      </div>
    </>
  );
}
export function ChannelsList({ app }: { app: string }) {
  return <ChannelsListContent key={app} app={app} />;
}
