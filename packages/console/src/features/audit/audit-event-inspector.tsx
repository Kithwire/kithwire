"use client";
import type { AuditEvent } from "@/api/types";
import { CopyIdButton } from "@/components/copy-field";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/lib/format";
import { strings } from "@/strings";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { JsonView } from "@/components/json-view";
import { Field } from "@/components/field";
export function AuditEventInspector({
  event,
  onClose,
}: {
  event: AuditEvent | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={event !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="top-0 right-0 left-auto h-dvh max-h-dvh w-full max-w-lg translate-x-0 translate-y-0 content-start rounded-none border-y-0 border-r-0 p-5 sm:p-6">
        {event && (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <span>{strings.audit.detailsTitle}</span>
                <Badge
                  variant={
                    event.decision === "allow" ? "success" : "destructive"
                  }
                >
                  {strings.audit.decisions[event.decision]}
                </Badge>
              </DialogTitle>
              <DialogDescription className="font-mono text-xs [overflow-wrap:anywhere]">
                {event.action}
              </DialogDescription>
            </DialogHeader>
            <dl className="divide-y">
              <Field label={strings.audit.eventId}>
                <span className="tabular-nums font-mono text-xs">
                  {String(event.id)}
                </span>
              </Field>
              <Field label={strings.audit.at}>
                <span className="tabular-nums">{formatDateTime(event.at)}</span>
              </Field>
              <Field label={strings.audit.actor}>
                <span className="inline-flex max-w-full flex-wrap items-center gap-1.5">
                  <Badge variant="outline">
                    {strings.audit.actorTypes[event.actor_type] ??
                      event.actor_type}
                  </Badge>
                  <span className="font-mono text-xs [overflow-wrap:anywhere]">
                    {event.actor_id ?? "—"}
                  </span>
                  {event.actor_id && (
                    <CopyIdButton
                      value={event.actor_id}
                      label={strings.audit.actorId}
                    />
                  )}
                </span>
              </Field>
              <Field label={strings.audit.requestId}>
                {event.request_id ? (
                  <span className="inline-flex max-w-full flex-wrap items-center gap-1 font-mono text-xs">
                    {event.request_id}
                    <CopyIdButton
                      value={event.request_id}
                      label={strings.audit.requestId}
                    />
                  </span>
                ) : (
                  "—"
                )}
              </Field>
            </dl>
            <div className="grid gap-1.5">
              <h3 className="text-xs font-medium text-muted-foreground">
                {strings.audit.target}
              </h3>
              <JsonView value={event.target} />
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
