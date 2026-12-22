"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAdminClient } from "@/api/context";
import { POLICY_PRESETS, type PolicyPreset } from "@/api/types";
import { CardSkeleton, ErrorState } from "@/components/states";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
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
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import {
  draftFromPolicy,
  POLICY_ACTIONS,
  POLICY_COLUMNS,
  type PolicyDraft,
  policyFromDraft,
  toggle,
} from "./policy-draft";

interface KeyedEdit {
  app: string;
  baseKey: string;
  draft: PolicyDraft;
}

const snapshotKey = (draft: PolicyDraft) =>
  JSON.stringify(policyFromDraft(draft));

function PolicyMatrix({
  draft,
  canWrite,
  onChange,
}: {
  draft: PolicyDraft;
  canWrite: boolean;
  onChange: (draft: PolicyDraft) => void;
}) {
  return (
    <Table stackOnMobile className="policy-matrix">
      <TableHeader>
        <TableRow>
          <TableHead>{strings.audit.action}</TableHead>
          {POLICY_COLUMNS.map(({ list, role }) => (
            <TableHead key={`${list}.${role}`} className="text-center">
              {strings.settings[list]} · {strings.settings[role]}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {POLICY_ACTIONS.map((action) => (
          <TableRow key={action}>
            <TableCell className="font-mono text-xs">{action}</TableCell>
            {POLICY_COLUMNS.map(({ list, role }) => (
              <TableCell key={`${list}.${role}`} className="p-0 text-center">
                <label className="flex min-h-9 w-full items-center justify-center gap-2 text-left @max-[52rem]:justify-between has-enabled:cursor-pointer">
                  <span
                    aria-hidden="true"
                    className="hidden text-xs @max-[52rem]:inline"
                  >
                    {strings.settings[list]} · {strings.settings[role]}
                  </span>
                  <Checkbox
                    aria-label={`${strings.settings[list]} ${strings.settings[role]} ${action}`}
                    checked={draft.lists[`${list}.${role}`].has(action)}
                    disabled={!canWrite}
                    onCheckedChange={() =>
                      onChange(toggle(draft, list, role, action))
                    }
                  />
                </label>
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function PolicyEditor({
  app,
  canWrite,
}: {
  app: string;
  canWrite: boolean;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const policy = useQuery({
    queryKey: keys.policy(app),
    queryFn: ({ signal }) => client.policy(app, { signal }),
  });
  const [edit, setEdit] = useState<KeyedEdit | null>(null);
  const save = useMutation({
    mutationFn: (value: PolicyDraft) =>
      client.replacePolicy(app, policyFromDraft(value)),
    onSuccess: (saved, submitted) => {
      const submittedKey = snapshotKey(submitted);
      const nextBaseKey = snapshotKey(draftFromPolicy(saved));
      setEdit((prev) => {
        if (prev === null || prev.app !== app) return null;
        if (snapshotKey(prev.draft) === submittedKey) return null;
        return { app, baseKey: nextBaseKey, draft: prev.draft };
      });
      queryClient.setQueryData(keys.policy(app), saved);
      toast(strings.settings.policySaved, "success");
    },
  });

  if (policy.isPending)
    return (
      <Card>
        <CardSkeleton lines={4} />
      </Card>
    );
  if (policy.isError)
    return <ErrorState error={policy.error} onRetry={() => policy.refetch()} />;

  const serverDraft = draftFromPolicy(policy.data);
  const baseKey = snapshotKey(serverDraft);
  const current =
    canWrite && edit !== null && edit.app === app && edit.baseKey === baseKey
      ? edit.draft
      : serverDraft;
  const isDirty = snapshotKey(current) !== baseKey;

  const updateDraft = (next: PolicyDraft) => {
    if (save.isPending) return;
    if (save.isSuccess || save.isError) save.reset();
    setEdit({ app, baseKey, draft: next });
  };

  const resetDraft = () => {
    setEdit(null);
    save.reset();
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{strings.settings.policy}</CardTitle>
          {isDirty && (
            <Badge
              variant="warning"
              className="whitespace-normal [overflow-wrap:anywhere]"
            >
              {strings.common.unsavedChanges}
            </Badge>
          )}
        </div>
        {canWrite && (
          <div className="flex flex-wrap items-center gap-2">
            {isDirty && (
              <Button
                variant="outline"
                size="sm"
                disabled={save.isPending}
                onClick={resetDraft}
              >
                {strings.common.reset}
              </Button>
            )}
            <Button
              size="sm"
              disabled={!isDirty || save.isPending}
              onClick={() => save.mutate(current)}
            >
              {save.isPending
                ? strings.common.saving
                : strings.settings.savePolicy}
            </Button>
          </div>
        )}
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-3 px-[min(5vw,1.25rem)] [overflow-wrap:anywhere]">
        <p className="text-sm text-muted-foreground">
          {strings.settings.policyHint}
        </p>
        <div className="grid grid-cols-1 gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Label htmlFor="policy-preset">{strings.settings.preset}</Label>
            <Select
              items={strings.settings.presets}
              value={current.preset}
              disabled={!canWrite || save.isPending}
              onValueChange={(value) =>
                updateDraft({ ...current, preset: value as PolicyPreset })
              }
            >
              <SelectTrigger
                id="policy-preset"
                className="h-auto min-h-9 w-48 max-w-full gap-1 px-2 py-1 whitespace-normal"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {POLICY_PRESETS.map((preset) => (
                  <SelectItem key={preset} value={preset}>
                    {strings.settings.presets[preset]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">
            {strings.settings.presetHints[current.preset]}
          </p>
        </div>
        {save.isError && (
          <Alert variant="destructive">{errorMessage(save.error)}</Alert>
        )}
        <div className="rounded-md border">
          <PolicyMatrix
            draft={current}
            canWrite={canWrite && !save.isPending}
            onChange={updateDraft}
          />
        </div>
      </CardContent>
    </Card>
  );
}
