"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { useAdminClient } from "@/api/context";
import { PlusIcon } from "@/components/icons";
import { SecretReveal, SecretRevealDialog } from "@/components/secret-reveal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { useSecretReveal } from "@/hooks/use-secret-reveal";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import type { AdminAction } from "@/permissions";
import { strings } from "@/strings";
import { GrantsPicker, orderedGrants } from "./grants-picker";

type ExpiryParse = { ok: true; iso: string | undefined } | { ok: false };

/** Validates `datetime-local` text: empty is valid; otherwise must be a future instant. */
export function parseFutureExpiry(
  local: string,
  now = Date.now(),
): ExpiryParse {
  const trimmed = local.trim();
  if (trimmed === "") return { ok: true, iso: undefined };
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= now) {
    return { ok: false };
  }
  return { ok: true, iso: parsed.toISOString() };
}

function CreateForm({
  app,
  held,
  reveal,
  onCancel,
}: {
  app: string;
  held: ReadonlySet<AdminAction>;
  reveal: (created: Promise<{ readonly secret: string }>) => Promise<void>;
  onCancel: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [name, setName] = useState("");
  const [grants, setGrants] = useState<ReadonlySet<AdminAction>>(new Set());
  const [expiry, setExpiry] = useState("");
  const [expiryError, setExpiryError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: (expiresAt: string | undefined) =>
      reveal(
        client.createApiKey(app, {
          name: name.trim(),
          grants: orderedGrants(grants),
          ...(expiresAt ? { expires_at: expiresAt } : {}),
        }),
      ),
    onSuccess: () => {
      toast(strings.apiKeys.createdToast, "success");
      return queryClient.invalidateQueries({ queryKey: keys.apiKeys(app) });
    },
  });

  const parsedExpiry = parseFutureExpiry(expiry);
  const canSubmit =
    name.trim() !== "" &&
    grants.size > 0 &&
    parsedExpiry.ok &&
    !create.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const check = parseFutureExpiry(expiry);
    if (!check.ok) {
      setExpiryError(strings.apiKeys.expiresInvalid);
      return;
    }
    setExpiryError(null);
    if (name.trim() !== "" && grants.size > 0 && !create.isPending) {
      create.mutate(check.iso);
    }
  };

  const invalidExpiry =
    expiryError !== null || (expiry.trim() !== "" && !parsedExpiry.ok);

  return (
    <form className="grid gap-3" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{strings.apiKeys.createTitle}</DialogTitle>
        <DialogDescription>
          {strings.apiKeys.createDescription}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor="key-name">{strings.apiKeys.name}</Label>
        <Input
          id="key-name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <GrantsPicker value={grants} offered={held} onChange={setGrants} />
      <div className="grid gap-1.5">
        <Label htmlFor="key-expiry">{strings.apiKeys.expires}</Label>
        <Input
          id="key-expiry"
          type="datetime-local"
          value={expiry}
          aria-invalid={invalidExpiry || undefined}
          onChange={(event) => {
            setExpiry(event.target.value);
            setExpiryError(null);
          }}
        />
        <p
          className={
            invalidExpiry
              ? "text-xs text-error"
              : "text-xs text-muted-foreground"
          }
          role={invalidExpiry ? "alert" : undefined}
        >
          {invalidExpiry
            ? strings.apiKeys.expiresInvalid
            : strings.apiKeys.expiresHint}
        </p>
      </div>
      {grants.size === 0 && (
        <p className="text-xs text-muted-foreground">
          {strings.apiKeys.grantsRequired}
        </p>
      )}
      {create.isError && (
        <Alert variant="destructive">{errorMessage(create.error)}</Alert>
      )}
      <DialogFooter>
        <Button
          variant="outline"
          disabled={create.isPending}
          onClick={onCancel}
        >
          {strings.common.cancel}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {create.isPending ? strings.common.creating : strings.common.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Creates an API key, then shows its secret once without caching it. */
export function CreateApiKeyDialog({
  app,
  held,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  app: string;
  held: ReadonlySet<AdminAction>;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;
  const [openCount, setOpenCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  const { secret, reveal, forget } = useSecretReveal();

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpenCount((count) => count + 1);
  }

  useEffect(() => {
    if (!open) forget();
  }, [open, forget]);

  const close = () => {
    setOpen(false);
    forget();
  };
  return (
    <SecretRevealDialog
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else close();
      }}
      locked={secret !== null}
      trigger={
        hideTrigger ? undefined : (
          <Button onClick={() => setOpen(true)}>
            <PlusIcon className="size-4" />
            {strings.apiKeys.create}
          </Button>
        )
      }
    >
      {open &&
        (secret === null ? (
          <CreateForm
            key={openCount}
            app={app}
            held={held}
            reveal={reveal}
            onCancel={close}
          />
        ) : (
          <SecretReveal secret={secret} onDone={close} />
        ))}
    </SecretRevealDialog>
  );
}
