"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { ApiKey } from "@/api/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import type { AdminAction } from "@/permissions";
import { strings } from "@/strings";
import { GrantsPicker, orderedGrants } from "./grants-picker";

/** Renames a key or changes its grants, within the grants the Operator holds. */
export function EditApiKeyDialog({
  app,
  apiKey,
  held,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  app: string;
  apiKey: ApiKey;
  held: ReadonlySet<AdminAction>;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;
  const [name, setName] = useState(apiKey.name);
  const [grants, setGrants] = useState<ReadonlySet<AdminAction>>(
    new Set(apiKey.grants),
  );
  const update = useMutation({
    mutationFn: () =>
      client.updateApiKey(app, apiKey.id, {
        name: name.trim(),
        grants: orderedGrants(grants),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: keys.apiKeys(app) });
      toast(strings.apiKeys.updatedToast, "success");
      setOpen(false);
    },
  });
  const reset = (next: boolean) => {
    if (!next && update.isPending) return;
    setOpen(next);
    if (next) {
      setName(apiKey.name);
      setGrants(new Set(apiKey.grants));
      update.reset();
    }
  };
  const trimmedName = name.trim();
  const canSubmit = trimmedName !== "" && grants.size > 0 && !update.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) update.mutate();
  };
  return (
    <Dialog open={open} onOpenChange={reset}>
      {!hideTrigger && (
        <Button variant="ghost" size="sm" onClick={() => reset(true)}>
          {strings.common.edit}
        </Button>
      )}
      <DialogContent>
        <form className="grid gap-3" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{strings.apiKeys.editTitle}</DialogTitle>
            <DialogDescription>
              {strings.apiKeys.editDescription}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor={`key-name-${apiKey.id}`}>
              {strings.apiKeys.name}
            </Label>
            <Input
              id={`key-name-${apiKey.id}`}
              required
              value={name}
              aria-invalid={trimmedName === "" || undefined}
              onChange={(event) => setName(event.target.value)}
            />
            {trimmedName === "" && (
              <p className="text-xs text-error">
                {strings.apiKeys.nameRequired}
              </p>
            )}
          </div>
          <GrantsPicker value={grants} offered={held} onChange={setGrants} />
          {grants.size === 0 && (
            <p className="text-xs text-muted-foreground">
              {strings.apiKeys.grantsRequired}
            </p>
          )}
          {update.isError && (
            <Alert variant="destructive">{errorMessage(update.error)}</Alert>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={update.isPending}
              onClick={() => reset(false)}
            >
              {strings.common.cancel}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {update.isPending ? strings.common.saving : strings.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
