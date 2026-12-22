"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useAdminClient } from "@/api/context";
import type { Webhook } from "@/api/types";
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
import { WEBHOOK_SECRET_TEXT } from "./webhook-form-dialog";

/** Asks first, then rolls the endpoint's signing secret and shows the new one once. */
export function RollWebhookSecretButton({
  app,
  webhook,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  app: string;
  webhook: Webhook;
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
    // The new secret goes to the reveal and nowhere else: the mutation
    // resolves without it.
    mutationFn: () => reveal(client.rollWebhookSecret(app, webhook.id)),
    onSuccess: () => {
      toast(strings.webhooks.rolledToast, "success");
      return queryClient.invalidateQueries({ queryKey: keys.webhooks(app) });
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
            {strings.webhooks.roll}
          </Button>
        )
      }
    >
      {secret !== null ? (
        <SecretReveal
          secret={secret}
          onDone={closeAfterReveal}
          text={WEBHOOK_SECRET_TEXT}
        />
      ) : (
        <>
          <DialogHeader>
            <DialogTitle>{strings.webhooks.rollTitle}</DialogTitle>
            <DialogDescription>{strings.webhooks.rollBody}</DialogDescription>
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
              {roll.isPending
                ? strings.webhooks.rolling
                : strings.webhooks.roll}
            </Button>
          </DialogFooter>
        </>
      )}
    </SecretRevealDialog>
  );
}
