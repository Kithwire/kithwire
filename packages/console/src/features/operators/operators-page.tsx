"use client";
import { IdentityMark } from "@/components/identity-mark";

import { useAdminClient } from "@/api/context";
import type { Operator } from "@/api/types";
import { ActionsHead } from "@/components/actions-head";
import { ShieldIcon } from "@/components/icons";
import { LoadMore } from "@/components/load-more";
import { PageHeader } from "@/components/page-header";
import {
  EmptyState,
  ErrorState,
  LoadingRows,
  NoAccess,
} from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useCursorList } from "@/hooks/use-cursor-list";
import { usePermissions } from "@/hooks/use-me";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { InviteOperatorDialog } from "./invite-operator-dialog";
import { OperatorActions } from "./operator-actions";

function RoleSummary({ operator }: { operator: Operator }) {
  if (operator.is_owner) return <Badge>{strings.operators.owner}</Badge>;
  if (operator.roles.length === 0)
    return (
      <span className="text-muted-foreground">{strings.operators.noRole}</span>
    );
  return (
    <div className="flex flex-wrap gap-1">
      {operator.roles.map((grant) => (
        <Badge key={grant.application_id} variant="secondary">
          {grant.application_id}: {strings.operators.roleNames[grant.role]}
          {grant.content_read && ` + ${strings.operators.contentRead}`}
        </Badge>
      ))}
    </div>
  );
}

function OperatorsTable() {
  const client = useAdminClient();
  const list = useCursorList(keys.operators, (cursor, signal) =>
    client.listOperators({ cursor }, { signal }),
  );
  if (list.isPending) return <LoadingRows />;
  if (list.isError)
    return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  if (list.items.length === 0)
    return (
      <EmptyState icon={ShieldIcon} action={<InviteOperatorDialog />}>
        {strings.operators.empty}
      </EmptyState>
    );
  return (
    <>
      <Table stackOnMobile>
        <TableHeader>
          <TableRow>
            <TableHead>{strings.operators.name}</TableHead>
            <TableHead>{strings.operators.email}</TableHead>
            <TableHead>{strings.operators.roles}</TableHead>
            <TableHead>{strings.operators.status}</TableHead>
            <ActionsHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.items.map((operator) => (
            <TableRow key={operator.id}>
              <TableCell
                mobileLabel={strings.operators.name}
                className="font-medium"
              >
                <div className="flex items-center gap-2.5">
                  <IdentityMark
                    id={operator.id}
                    name={operator.name || operator.email}
                  />
                  {operator.name}
                </div>
              </TableCell>
              <TableCell mobileLabel={strings.operators.email}>
                {operator.email}
              </TableCell>
              <TableCell mobileLabel={strings.operators.roles}>
                <RoleSummary operator={operator} />
              </TableCell>
              <TableCell mobileLabel={strings.operators.status}>
                {operator.disabled_at === null ? (
                  <Badge variant="success">{strings.operators.active}</Badge>
                ) : (
                  <Badge variant="outline">{strings.operators.disabled}</Badge>
                )}
              </TableCell>
              <TableCell mobileLabel={strings.common.actions}>
                <OperatorActions operator={operator} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <LoadMore {...list} />
    </>
  );
}

/** Deployment owner only: everyone else sees no controls and no list. */
export function OperatorsPage() {
  const { ready, isOwner } = usePermissions(undefined);
  if (!ready) return <LoadingRows />;
  if (!isOwner) return <NoAccess />;
  return (
    <>
      <PageHeader
        title={strings.operators.title}
        description={strings.operators.subtitle}
        actions={<InviteOperatorDialog />}
      />
      <Card>
        <OperatorsTable />
      </Card>
    </>
  );
}
