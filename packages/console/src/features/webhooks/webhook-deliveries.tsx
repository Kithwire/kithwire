"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminClient } from "@/api/context";
import { AdminApiError } from "@/api/errors";
import type { WebhookDelivery, WebhookDeliveryStatus } from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ConfirmButton } from "@/components/confirm-dialog";
import { CopyIdButton } from "@/components/copy-field";
import { ArrowLeftIcon, RefreshIcon, WebhookIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { useCursorList } from "@/hooks/use-cursor-list";
import { formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { routes } from "@/lib/routes";
import { strings } from "@/strings";

const STATUS_VARIANT: Record<
  WebhookDeliveryStatus,
  "success" | "warning" | "destructive"
> = { delivered: "success", pending: "warning", dead: "destructive" };

/** The last attempt's outcome: the response status, or why there was none. */
const lastResult = (delivery: WebhookDelivery) => {
  if (delivery.attempts === 0) return "";
  if (delivery.response_status !== null)
    return `HTTP ${delivery.response_status}`;
  return delivery.last_error ?? "";
};

function DeliveryRow({
  app,
  webhookId,
  delivery,
}: {
  app: string;
  webhookId: string;
  delivery: WebhookDelivery;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  return (
    <TableRow>
      <TableCell mobileLabel={strings.webhooks.event}>
        <span className="font-mono text-xs">{delivery.event_type}</span>
        <div className="flex items-center gap-1">
          <span className="font-mono text-xs text-muted-foreground">
            {delivery.event_id}
          </span>
          <CopyIdButton
            value={delivery.event_id}
            label={strings.webhooks.event}
          />
        </div>
      </TableCell>
      <TableCell
        mobileLabel={strings.webhooks.channel}
        className="font-mono text-xs"
      >
        {delivery.channel_id ? (
          <Link
            className="text-primary hover:underline"
            href={routes.section("channels", app, delivery.channel_id)}
          >
            {delivery.channel_id}
          </Link>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </TableCell>
      <TableCell
        mobileLabel={strings.webhooks.eventTime}
        className="tabular-nums text-muted-foreground"
      >
        {formatDateTime(delivery.event_at)}
      </TableCell>
      <TableCell mobileLabel={strings.webhooks.status}>
        <Badge variant={STATUS_VARIANT[delivery.status]}>
          {strings.webhooks.deliveryStatuses[delivery.status]}
        </Badge>
      </TableCell>
      <TableCell
        mobileLabel={strings.webhooks.attempts}
        className="tabular-nums"
      >
        {delivery.attempts}
      </TableCell>
      <TableCell
        mobileLabel={strings.webhooks.lastResult}
        className="font-mono text-xs tabular-nums"
      >
        {lastResult(delivery)}
      </TableCell>
      <TableCell
        mobileLabel={strings.webhooks.nextAttempt}
        className="tabular-nums text-muted-foreground"
      >
        {delivery.status === "pending" && delivery.next_attempt_at !== null
          ? formatDateTime(delivery.next_attempt_at)
          : ""}
      </TableCell>
      <TableCell mobileLabel={strings.common.actions} className="text-right">
        <ConfirmButton
          variant="ghost"
          destructive={false}
          label={strings.webhooks.redeliver}
          title={strings.webhooks.redeliverTitle}
          description={strings.webhooks.redeliverBody}
          onConfirm={async () => {
            await client.redeliverWebhook(app, webhookId, delivery.id);
            toast(strings.webhooks.redeliveredToast, "success");
            await queryClient.invalidateQueries({
              queryKey: keys.webhookDeliveries(app, webhookId),
            });
          }}
        />
      </TableCell>
    </TableRow>
  );
}

function DeliveriesTable({
  app,
  webhookId,
}: {
  app: string;
  webhookId: string;
}) {
  const client = useAdminClient();
  const [status, setStatus] = useState("all");
  const list = useCursorList(
    keys.webhookDeliveries(app, webhookId),
    (cursor, signal) =>
      client.webhookDeliveries(app, webhookId, { cursor }, { signal }),
  );
  if (list.isPending) return <LoadingRows />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (list.items.length === 0)
    return (
      <EmptyState icon={WebhookIcon}>
        {strings.webhooks.deliveriesEmpty}
      </EmptyState>
    );
  const groups = ["all", "dead", "pending", "delivered"] as const;
  const byStatus = (filter: string) =>
    filter === "all"
      ? list.items
      : list.items.filter((row) => row.status === filter);
  const rows = byStatus(status);
  return (
    <Tabs value={status} onValueChange={setStatus}>
      <TabsList
        aria-label={strings.webhooks.loadedDeliveries}
        className="flex-wrap gap-x-3 gap-y-0 px-3 sm:px-5 max-sm:[&_button]:text-xs"
      >
        {groups.map((filter) => (
          <TabsTrigger key={filter} value={filter}>
            {filter === "all"
              ? strings.common.all
              : strings.webhooks.deliveryStatuses[filter]}
            <span className="ml-1.5 hidden rounded bg-muted px-1.5 text-xs font-normal tabular-nums text-muted-foreground sm:inline">
              {byStatus(filter).length}
            </span>
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value={status} className="mt-0">
        {list.hasNextPage && (
          <p className="px-5 py-2 text-xs text-muted-foreground">
            {strings.webhooks.loadedDeliveries}
          </p>
        )}
        {rows.length === 0 ? (
          <EmptyState icon={WebhookIcon}>
            {strings.webhooks.noDeliveryMatch}
          </EmptyState>
        ) : (
          <Table stackOnMobile>
            <TableHeader>
              <TableRow>
                <TableHead>{strings.webhooks.event}</TableHead>
                <TableHead>{strings.webhooks.channel}</TableHead>
                <TableHead>{strings.webhooks.eventTime}</TableHead>
                <TableHead>{strings.webhooks.status}</TableHead>
                <TableHead>{strings.webhooks.attempts}</TableHead>
                <TableHead>{strings.webhooks.lastResult}</TableHead>
                <TableHead>{strings.webhooks.nextAttempt}</TableHead>
                <ActionsHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((delivery) => (
                <DeliveryRow
                  key={delivery.id}
                  app={app}
                  webhookId={webhookId}
                  delivery={delivery}
                />
              ))}
            </TableBody>
          </Table>
        )}
        <LoadMore {...list} />
      </TabsContent>
    </Tabs>
  );
}

/** One endpoint's recent deliveries: state and attempts, never event data. */
export function WebhookDeliveries({
  app,
  webhookId,
}: {
  app: string;
  webhookId: string;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const webhook = useQuery({
    queryKey: keys.webhook(app, webhookId),
    queryFn: ({ signal }) => client.webhook(app, webhookId, { signal }),
  });
  if (webhook.isPending) return <LoadingRows />;
  if (webhook.error instanceof AdminApiError && webhook.error.status === 404)
    return (
      <EmptyState icon={WebhookIcon}>{strings.webhooks.notFound}</EmptyState>
    );
  if (webhook.isError)
    return (
      <ErrorState error={webhook.error} onRetry={() => webhook.refetch()} />
    );
  return (
    <>
      <Link
        className="mb-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        href={routes.section("webhooks", app)}
      >
        <ArrowLeftIcon className="size-3.5" />
        {strings.webhooks.backToEndpoints}
      </Link>
      <PageHeader
        title={strings.webhooks.deliveries}
        description={
          <>
            <span className="inline-flex items-center gap-1 break-all font-mono text-xs">
              {webhook.data.url}
              <CopyIdButton
                value={webhook.data.url}
                label={strings.webhooks.url}
              />
            </span>
            <span className="block">{strings.webhooks.deliveriesSubtitle}</span>
          </>
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void queryClient.invalidateQueries({
                queryKey: keys.webhookDeliveries(app, webhookId),
              })
            }
          >
            <RefreshIcon className="size-3.5" />
            {strings.common.refresh}
          </Button>
        }
      />
      <Card>
        <DeliveriesTable app={app} webhookId={webhookId} />
      </Card>
    </>
  );
}
