"use client";

import { useSearchParams } from "next/navigation";
import { useAdminClient } from "@/api/context";
import { ACTOR_TYPES, type ActorType } from "@/api/types";
import { PageHeader } from "@/components/page-header";
import { LoadingRows, NoAccess } from "@/components/states";
import { Card } from "@/components/ui/card";
import { usePermissions } from "@/hooks/use-me";
import { useReplaceSearchParams } from "@/hooks/use-search-param";
import { keys } from "@/lib/query-keys";
import { ADMIN_ACTIONS } from "@/permissions";
import { strings } from "@/strings";
import {
  type AuditDecision,
  AuditFilterForm,
  type AuditFilters,
  AuditTable,
  hasActiveAuditFilters,
  toAuditApiQuery,
} from "./audit-log";

const DEPLOYMENT_AUDIT_ACTIONS: readonly string[] = [
  "applications.create",
  "operators.manage",
  ...ADMIN_ACTIONS,
];

const isActorType = (raw: string | null): raw is ActorType =>
  raw !== null && (ACTOR_TYPES as readonly string[]).includes(raw);

const parseDecision = (raw: string | null): AuditDecision | undefined =>
  raw === "allow" || raw === "deny" ? raw : undefined;

/**
 * The deployment audit log: rows that belong to no Application (Operator
 * changes, refusals outside any Application). Deployment owner only.
 */
export function DeploymentAuditLog() {
  const client = useAdminClient();
  const { ready, isOwner } = usePermissions(undefined);
  const searchParams = useSearchParams();
  const replaceParams = useReplaceSearchParams();
  if (!ready) return <LoadingRows />;
  if (!isOwner) return <NoAccess />;

  const rawActor = searchParams.get("actor_type");
  const filters: AuditFilters = {
    actor_type: isActorType(rawActor) ? rawActor : undefined,
    actor_id: searchParams.get("actor_id") || undefined,
    action: searchParams.get("action") || undefined,
    decision: parseDecision(searchParams.get("decision")),
  };
  const filterKey = JSON.stringify([
    filters.actor_type ?? "",
    filters.actor_id ?? "",
    filters.action ?? "",
    filters.decision ?? "",
  ]);

  const applyFilters = (next: AuditFilters) => {
    replaceParams({
      actor_type: next.actor_type,
      actor_id: next.actor_id,
      action: next.action,
      decision: next.decision,
    });
  };

  const apiQuery = toAuditApiQuery(filters);
  return (
    <>
      <PageHeader
        title={strings.audit.deploymentTitle}
        description={strings.audit.deploymentSubtitle}
      />
      <Card>
        <AuditFilterForm
          key={filterKey}
          initial={filters}
          onApply={applyFilters}
          contentReads={false}
          actionSuggestions={DEPLOYMENT_AUDIT_ACTIONS}
          datalistId="kithwire-deployment-audit-actions"
        />
        <AuditTable
          queryKey={[...keys.deploymentAudit, apiQuery]}
          fetchPage={(cursor, signal) =>
            client.deploymentAuditEvents({ ...apiQuery, cursor }, { signal })
          }
          decision={filters.decision}
          filtered={hasActiveAuditFilters(filters)}
          onClearFilters={() => applyFilters({})}
        />
      </Card>
    </>
  );
}
