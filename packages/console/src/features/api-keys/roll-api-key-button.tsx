"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAdminClient } from "@/api/context";
import type { ApiKey } from "@/api/types";
import { SecretReveal, SecretRevealDialog } from "@/components/secret-reveal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSecretReveal } from "@/hooks/use-secret-reveal";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

/** Asks first, then rolls the key and shows its new secret once without caching it. */
export function RollApiKeyButton({
  app,
  apiKey,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  app: string;
  apiKey: ApiKey;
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
  const { secret, reveal, forget } = useSecretReveal();
  const roll = useMutation({
    mutationFn: () => reveal(client.rollApiKey(app, apiKey.id)),
    onSuccess: () => {
      toast(strings.apiKeys.rolledToast, "success");
      return queryClient.invalidateQueries({ queryKey: keys.apiKeys(app) });
    },
  });
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) {
      forget();
      roll.reset();
    }
  };
  const closeAfterReveal = () => {
    setOpen(false);
    forget();
    roll.reset();
  };
  return (
    <SecretRevealDialog
      open={open}
      onOpenChange={change}
      locked={secret !== null}
      trigger={
        hideTrigger ? undefined : (
          <Button variant="ghost" size="sm" onClick={() => change(true)}>
            {strings.apiKeys.roll}
          </Button>
        )
      }
    >
      {secret !== null ? (
        <SecretReveal secret={secret} onDone={closeAfterReveal} />
      ) : (
        <>
          <DialogHeader>
            <DialogTitle>{strings.apiKeys.rollTitle}</DialogTitle>
            <DialogDescription>{strings.apiKeys.rollBody}</DialogDescription>
          </DialogHeader>
          {roll.isError && (
            <Alert variant="destructive">{errorMessage(roll.error)}</Alert>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => change(false)}>
              {strings.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={roll.isPending}
              onClick={() => roll.mutate()}
            >
              {roll.isPending ? strings.apiKeys.rolling : strings.apiKeys.roll}
            </Button>
          </DialogFooter>
        </>
      )}
    </SecretRevealDialog>
  );
}
