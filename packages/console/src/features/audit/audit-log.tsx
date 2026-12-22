"use client";

import { AuditEventInspector } from "./audit-event-inspector";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import {
  ACTOR_TYPES,
  type ActorType,
  type AuditEvent,
  type AuditQuery,
  type Page,
} from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ApplicationGate } from "@/components/application-gate";
import { CopyIdButton } from "@/components/copy-field";
import { AuditIcon, CodeIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCursorList } from "@/hooks/use-cursor-list";
import { useReplaceSearchParams } from "@/hooks/use-search-param";
import { formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { ADMIN_ACTIONS } from "@/permissions";
import { strings } from "@/strings";

const ALL_VALUE = "__all__";

export type AuditDecision = "allow" | "deny";

export type AuditFilters = Omit<AuditQuery, "cursor" | "limit"> & {
  decision?: AuditDecision;
};

const isActorType = (raw: string | null): raw is ActorType =>
  raw !== null && (ACTOR_TYPES as readonly string[]).includes(raw);

const parseDecision = (raw: string | null): AuditDecision | undefined =>
  raw === "allow" || raw === "deny" ? raw : undefined;

export function hasActiveAuditFilters(filters: AuditFilters): boolean {
  return Boolean(
    filters.actor_type ||
      filters.actor_id ||
      filters.action ||
      filters.content_reads ||
      filters.decision,
  );
}

/** Strips client-only `decision` before sending the query to the Admin API. */
export function toAuditApiQuery(
  filters: AuditFilters,
): Omit<AuditQuery, "cursor" | "limit"> {
  return {
    actor_type: filters.actor_type,
    actor_id: filters.actor_id,
    action: filters.action,
    content_reads: filters.content_reads,
  };
}

function AuditRow({
  event,
  onInspect,
}: {
  event: AuditEvent;
  onInspect: (event: AuditEvent) => void;
}) {
  const targetJson = JSON.stringify(event.target);
  return (
    <TableRow>
      <TableCell
        mobileLabel={strings.audit.at}
        className="tabular-nums text-muted-foreground"
      >
        {formatDateTime(event.at)}
      </TableCell>
      <TableCell mobileLabel={strings.audit.actor}>
        <div className="flex flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
          <Badge variant="outline">
            {strings.audit.actorTypes[event.actor_type] ?? event.actor_type}
          </Badge>
          <span className="font-mono text-xs">{event.actor_id ?? "—"}</span>
          {event.actor_id && (
            <CopyIdButton
              value={event.actor_id}
              label={strings.audit.actorId}
            />
          )}
        </div>
      </TableCell>
      <TableCell
        mobileLabel={strings.audit.action}
        className="font-mono text-xs"
      >
        {event.action}
      </TableCell>
      <TableCell
        mobileLabel={strings.audit.target}
        className="max-w-xs truncate font-mono text-xs"
        title={targetJson}
      >
        {targetJson}
      </TableCell>
      <TableCell
        mobileLabel={strings.audit.requestId}
        className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]"
      >
        {event.request_id ? (
          <span className="inline-flex items-center gap-1">
            <span>{event.request_id}</span>
            <CopyIdButton
              value={event.request_id}
              label={strings.audit.requestId}
            />
          </span>
        ) : (
          "—"
        )}
      </TableCell>
      <TableCell mobileLabel={strings.audit.decision}>
        <Badge variant={event.decision === "allow" ? "success" : "destructive"}>
          {strings.audit.decisions[event.decision]}
        </Badge>
      </TableCell>
      <TableCell mobileLabel={strings.common.actions} className="text-right">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onInspect(event)}
          aria-label={`${strings.audit.inspect} ${event.action}`}
        >
          <CodeIcon className="size-3.5" />
          {strings.audit.inspect}
        </Button>
      </TableCell>
    </TableRow>
  );
}

/** One audit log, newest first, under the given filters. */
export function AuditTable({
  queryKey,
  fetchPage,
  decision,
  filtered = false,
  onClearFilters,
}: {
  queryKey: readonly unknown[];
  fetchPage: (
    cursor: string | undefined,
    signal?: AbortSignal,
  ) => Promise<Page<AuditEvent>>;
  decision?: AuditDecision;
  filtered?: boolean;
  onClearFilters?: () => void;
}) {
  const list = useCursorList(queryKey, fetchPage);
  const [inspected, setInspected] = useState<AuditEvent | null>(null);

  if (list.isPending) return <LoadingRows />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;

  const visible = decision
    ? list.items.filter((item) => item.decision === decision)
    : list.items;

  if (visible.length === 0)
    return (
      <>
        <EmptyState
          icon={AuditIcon}
          action={
            filtered && onClearFilters ? (
              <Button variant="outline" size="sm" onClick={onClearFilters}>
                {strings.common.clearFilters}
              </Button>
            ) : undefined
          }
        >
          {list.hasNextPage
            ? strings.audit.emptyLoadedPages
            : filtered
              ? strings.audit.emptyFiltered
              : strings.audit.empty}
        </EmptyState>
        <LoadMore {...list} />
      </>
    );

  return (
    <>
      <Table stackOnMobile>
        <TableHeader>
          <TableRow>
            <TableHead>{strings.audit.at}</TableHead>
            <TableHead>{strings.audit.actor}</TableHead>
            <TableHead>{strings.audit.action}</TableHead>
            <TableHead>{strings.audit.target}</TableHead>
            <TableHead>{strings.audit.requestId}</TableHead>
            <TableHead>{strings.audit.decision}</TableHead>
            <ActionsHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {visible.map((event) => (
            <AuditRow
              key={String(event.id)}
              event={event}
              onInspect={setInspected}
            />
          ))}
        </TableBody>
      </Table>
      <LoadMore {...list} />
      <AuditEventInspector
        event={inspected}
        onClose={() => setInspected(null)}
      />
    </>
  );
}

/** Actor, action, and decision filters; `contentReads` adds the Content-reads-only switch. */
export function AuditFilterForm({
  initial = {},
  onApply,
  contentReads: offerContentReads = true,
  actionSuggestions = ADMIN_ACTIONS,
  datalistId = "kithwire-audit-actions",
}: {
  initial?: AuditFilters;
  onApply: (filters: AuditFilters) => void;
  contentReads?: boolean;
  actionSuggestions?: readonly string[];
  datalistId?: string;
}) {
  const [actorType, setActorType] = useState<ActorType | "">(
    initial.actor_type ?? "",
  );
  const [actorId, setActorId] = useState(initial.actor_id ?? "");
  const [action, setAction] = useState(initial.action ?? "");
  const [contentReads, setContentReads] = useState(
    Boolean(initial.content_reads),
  );
  const [decision, setDecision] = useState<AuditDecision | "">(
    initial.decision ?? "",
  );

  const apply = (event: FormEvent) => {
    event.preventDefault();
    onApply({
      actor_type: actorType || undefined,
      actor_id: actorId.trim() || undefined,
      action: action.trim() || undefined,
      content_reads: contentReads || undefined,
      decision: decision || undefined,
    });
  };

  const hasDraft =
    actorType !== "" ||
    actorId !== "" ||
    action !== "" ||
    contentReads ||
    decision !== "";

  return (
    <form
      className="grid grid-cols-1 items-center gap-2 border-b p-4 sm:flex sm:flex-wrap max-sm:[&>input]:max-w-none max-sm:[&>button]:w-full"
      onSubmit={apply}
    >
      <Select
        items={{
          [ALL_VALUE]: strings.audit.actorType + " · " + strings.common.all,
          ...strings.audit.actorTypes,
        }}
        value={actorType || ALL_VALUE}
        onValueChange={(value) =>
          setActorType(value === ALL_VALUE ? "" : (value as ActorType))
        }
      >
        <SelectTrigger aria-label={strings.audit.actorType} className="w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_VALUE}>
            {strings.audit.actorType}: {strings.common.all}
          </SelectItem>
          {ACTOR_TYPES.map((type) => (
            <SelectItem key={type} value={type}>
              {strings.audit.actorTypes[type]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        className="max-w-44"
        aria-label={strings.audit.actorId}
        placeholder={strings.audit.actorId}
        value={actorId}
        onChange={(event) => setActorId(event.target.value)}
      />
      <Input
        className="max-w-44"
        list={datalistId}
        aria-label={strings.audit.action}
        placeholder={strings.audit.action}
        value={action}
        onChange={(event) => setAction(event.target.value)}
      />
      <datalist id={datalistId}>
        {actionSuggestions.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>
      <Select
        items={{
          [ALL_VALUE]: strings.audit.allDecisions,
          ...strings.audit.decisions,
        }}
        value={decision || ALL_VALUE}
        onValueChange={(value) =>
          setDecision(value === ALL_VALUE ? "" : (value as AuditDecision))
        }
      >
        <SelectTrigger aria-label={strings.audit.decision} className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL_VALUE}>
            {strings.audit.allDecisions}
          </SelectItem>
          <SelectItem value="allow">{strings.audit.decisions.allow}</SelectItem>
          <SelectItem value="deny">{strings.audit.decisions.deny}</SelectItem>
        </SelectContent>
      </Select>
      {offerContentReads && (
        <div className="flex items-center gap-1.5 text-sm">
          <Checkbox
            id={`${datalistId}-content-reads`}
            checked={contentReads}
            onCheckedChange={(checked) => setContentReads(checked === true)}
          />
          <Label
            htmlFor={`${datalistId}-content-reads`}
            className="cursor-pointer font-normal"
          >
            {strings.audit.contentReadsOnly}
          </Label>
        </div>
      )}
      <Button type="submit" variant="outline">
        {strings.audit.apply}
      </Button>
      {hasDraft && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setActorType("");
            setActorId("");
            setAction("");
            setContentReads(false);
            setDecision("");
            onApply({});
          }}
        >
          {strings.common.clearFilters}
        </Button>
      )}
    </form>
  );
}

function ApplicationAuditLog({ app }: { app: string }) {
  const client = useAdminClient();
  const searchParams = useSearchParams();
  const replaceParams = useReplaceSearchParams();

  const rawActor = searchParams.get("actor_type");
  const filters: AuditFilters = {
    actor_type: isActorType(rawActor) ? rawActor : undefined,
    actor_id: searchParams.get("actor_id") || undefined,
    action: searchParams.get("action") || undefined,
    content_reads: searchParams.get("content_reads") === "true" || undefined,
    decision: parseDecision(searchParams.get("decision")),
  };
  const filterKey = JSON.stringify([
    filters.actor_type ?? "",
    filters.actor_id ?? "",
    filters.action ?? "",
    Boolean(filters.content_reads),
    filters.decision ?? "",
  ]);

  const applyFilters = (next: AuditFilters) => {
    replaceParams({
      actor_type: next.actor_type,
      actor_id: next.actor_id,
      action: next.action,
      content_reads: next.content_reads ? "true" : undefined,
      decision: next.decision,
    });
  };

  const clearFilters = () => {
    applyFilters({});
  };

  const apiQuery = toAuditApiQuery(filters);

  return (
    <>
      <PageHeader
        title={strings.audit.title}
        description={strings.audit.subtitle}
      />
      <Card>
        <AuditFilterForm
          key={filterKey}
          initial={filters}
          onApply={applyFilters}
        />
        <AuditTable
          queryKey={[...keys.audit(app), apiQuery]}
          fetchPage={(cursor, signal) =>
            client.auditEvents(app, { ...apiQuery, cursor }, { signal })
          }
          decision={filters.decision}
          filtered={hasActiveAuditFilters(filters)}
          onClearFilters={clearFilters}
        />
      </Card>
    </>
  );
}

/** An Application's audit log. */
export function AuditLog() {
  return (
    <ApplicationGate action="audit.read">
      {(app) => <ApplicationAuditLog key={app} app={app} />}
    </ApplicationGate>
  );
}
