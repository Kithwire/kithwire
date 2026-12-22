"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { Application } from "@/api/types";
import { CardSkeleton, ErrorState } from "@/components/states";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { errorMessage, formatDateTime } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

// Gateway limit (packages/gateway/src/rest/api/admin-application-api.ts).
export const SESSION_TTL_MAX_SECONDS = 2_592_000;

interface Draft {
  name: string;
  session_ttl_seconds: string;
  session_max_ttl_seconds: string;
}

interface KeyedEdit {
  app: string;
  baseKey: string;
  draft: Draft;
}

const draftOf = (application: Application): Draft => ({
  name: application.name,
  session_ttl_seconds: String(application.session_ttl_seconds),
  session_max_ttl_seconds: String(application.session_max_ttl_seconds),
});

const snapshotKey = (draft: Draft) =>
  `${draft.name}\0${draft.session_ttl_seconds}\0${draft.session_max_ttl_seconds}`;

const formatDuration = (raw: string): string | null => {
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds % 86400 === 0) {
    const days = seconds / 86400;
    return `${days} ${days === 1 ? "day" : "days"}`;
  }
  if (seconds % 3600 === 0) {
    const hours = seconds / 3600;
    return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  }
  return `${seconds}s`;
};

const FIELDS: ReadonlyArray<{
  key: keyof Draft;
  label: string;
  type: string;
  isDuration?: boolean;
}> = [
  { key: "name", label: strings.settings.name, type: "text" },
  {
    key: "session_ttl_seconds",
    label: strings.settings.sessionTtl,
    type: "number",
    isDuration: true,
  },
  {
    key: "session_max_ttl_seconds",
    label: strings.settings.sessionMaxTtl,
    type: "number",
    isDuration: true,
  },
];

export function SettingsForm({
  app,
  canWrite,
}: {
  app: string;
  canWrite: boolean;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const application = useQuery({
    queryKey: keys.application(app),
    queryFn: ({ signal }) => client.application(app, { signal }),
  });
  const [edit, setEdit] = useState<KeyedEdit | null>(null);
  const save = useMutation({
    mutationFn: (value: Draft) =>
      client.updateApplication(app, {
        name: value.name.trim(),
        session_ttl_seconds: Number(value.session_ttl_seconds),
        session_max_ttl_seconds: Number(value.session_max_ttl_seconds),
      }),
    onSuccess: (updated, submitted) => {
      const submittedKey = snapshotKey(submitted);
      const nextBaseKey = snapshotKey(draftOf(updated));
      setEdit((prev) => {
        if (prev === null || prev.app !== app) return null;
        if (snapshotKey(prev.draft) === submittedKey) return null;
        return { app, baseKey: nextBaseKey, draft: prev.draft };
      });
      queryClient.setQueryData(keys.application(app), updated);
      toast(strings.settings.saved, "success");
      return queryClient.invalidateQueries({ queryKey: keys.applications });
    },
  });

  if (application.isPending)
    return (
      <Card>
        <CardSkeleton />
      </Card>
    );
  if (application.isError)
    return (
      <ErrorState
        error={application.error}
        onRetry={() => application.refetch()}
      />
    );

  const serverDraft = draftOf(application.data);
  const baseKey = snapshotKey(serverDraft);
  const current =
    canWrite && edit !== null && edit.app === app && edit.baseKey === baseKey
      ? edit.draft
      : serverDraft;
  const isDirty = snapshotKey(current) !== baseKey;

  const ttl = Number(current.session_ttl_seconds);
  const maxTtl = Number(current.session_max_ttl_seconds);
  const ttlExceedsMax =
    Number.isFinite(ttl) && Number.isFinite(maxTtl) && ttl > maxTtl;
  const ttlTooLarge = Number.isFinite(ttl) && ttl > SESSION_TTL_MAX_SECONDS;
  const maxTtlTooLarge =
    Number.isFinite(maxTtl) && maxTtl > SESSION_TTL_MAX_SECONDS;
  const ttlExceedsLimit = ttlTooLarge || maxTtlTooLarge;
  const invalidValues =
    current.name.trim() === "" ||
    !Number.isInteger(ttl) ||
    ttl < 1 ||
    ttl > SESSION_TTL_MAX_SECONDS ||
    !Number.isInteger(maxTtl) ||
    maxTtl < 1 ||
    maxTtl > SESSION_TTL_MAX_SECONDS ||
    ttlExceedsMax;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isDirty || invalidValues || save.isPending) return;
    save.mutate(current);
  };

  const resetDraft = () => {
    setEdit(null);
    save.reset();
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{strings.settings.settings}</CardTitle>
          {isDirty && (
            <Badge
              variant="warning"
              className="whitespace-normal [overflow-wrap:anywhere]"
            >
              {strings.common.unsavedChanges}
            </Badge>
          )}
        </div>
        <span className="tabular-nums text-xs text-muted-foreground">
          {strings.settings.lastUpdated}{" "}
          {formatDateTime(application.data.updated_at)}
        </span>
      </CardHeader>
      <CardContent className="[overflow-wrap:anywhere]">
        <form className="grid max-w-2xl grid-cols-1 gap-5" onSubmit={submit}>
          {FIELDS.map((field) => {
            const preview = field.isDuration
              ? formatDuration(current[field.key])
              : null;
            const fieldInvalid =
              (field.key === "session_ttl_seconds" &&
                (ttlExceedsMax || ttlTooLarge)) ||
              (field.key === "session_max_ttl_seconds" && maxTtlTooLarge);
            return (
              <div key={field.key} className="grid grid-cols-1 gap-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor={`settings-${field.key}`}>{field.label}</Label>
                  {preview && (
                    <span className="tabular-nums text-xs text-muted-foreground">
                      ≈ {preview}
                    </span>
                  )}
                </div>
                <Input
                  id={`settings-${field.key}`}
                  type={field.type}
                  min={field.type === "number" ? 1 : undefined}
                  max={
                    field.type === "number"
                      ? SESSION_TTL_MAX_SECONDS
                      : undefined
                  }
                  step={field.type === "number" ? 1 : undefined}
                  value={current[field.key]}
                  readOnly={!canWrite}
                  disabled={save.isPending}
                  required
                  aria-invalid={fieldInvalid || undefined}
                  className={
                    field.type === "number" ? "tabular-nums" : undefined
                  }
                  onChange={(event) => {
                    if (save.isPending) return;
                    if (save.isError || save.isSuccess) save.reset();
                    setEdit({
                      app,
                      baseKey,
                      draft: { ...current, [field.key]: event.target.value },
                    });
                  }}
                />
              </div>
            );
          })}
          {ttlExceedsMax && (
            <Alert variant="destructive">
              {strings.settings.ttlExceedsMax}
            </Alert>
          )}
          {ttlExceedsLimit && (
            <Alert variant="destructive">
              {strings.settings.ttlExceedsLimit}
            </Alert>
          )}
          {save.isError && (
            <Alert variant="destructive">{errorMessage(save.error)}</Alert>
          )}
          {canWrite && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="submit"
                disabled={!isDirty || invalidValues || save.isPending}
              >
                {save.isPending ? strings.common.saving : strings.common.save}
              </Button>
              {isDirty && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={save.isPending}
                  onClick={resetDraft}
                >
                  {strings.common.reset}
                </Button>
              )}
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
