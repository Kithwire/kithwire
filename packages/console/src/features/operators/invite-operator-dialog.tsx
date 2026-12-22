"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { RoleGrant } from "@/api/types";
import { CopyField } from "@/components/copy-field";
import { PlusIcon } from "@/components/icons";
import { SecretRevealDialog } from "@/components/secret-reveal";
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
import { strings } from "@/strings";
import { RolesEditor } from "./roles-editor";

/** A set-password link to hand over: no email is sent. */
export function LinkReveal({
  url,
  onDone,
}: {
  url: string;
  onDone: () => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{strings.operators.linkTitle}</DialogTitle>
        <DialogDescription>{strings.operators.linkHint}</DialogDescription>
      </DialogHeader>
      <CopyField value={url} label={strings.operators.linkTitle} />
      <DialogFooter>
        <Button onClick={onDone}>{strings.common.close}</Button>
      </DialogFooter>
    </>
  );
}

function InviteForm({
  revealLink,
  onCancel,
}: {
  revealLink: (
    answer: Promise<{ readonly set_password_url: string }>,
  ) => Promise<void>;
  onCancel: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [roles, setRoles] = useState<RoleGrant[]>([]);
  const invite = useMutation({
    mutationFn: () =>
      revealLink(
        client.inviteOperator({
          email: email.trim(),
          name: name.trim(),
          roles,
        }),
      ),
    onSuccess: () => {
      toast(strings.operators.invitedToast, "success");
      return queryClient.invalidateQueries({ queryKey: keys.operators });
    },
  });
  const canSubmit =
    email.trim() !== "" && name.trim() !== "" && !invite.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) invite.mutate();
  };
  return (
    <form className="grid gap-3" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{strings.operators.inviteTitle}</DialogTitle>
        <DialogDescription>
          {strings.operators.inviteDescription}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-1.5">
        <Label htmlFor="operator-email">{strings.operators.email}</Label>
        <Input
          id="operator-email"
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="operator-name">{strings.operators.name}</Label>
        <Input
          id="operator-name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <RolesEditor value={roles} onChange={setRoles} />
      {invite.isError && (
        <Alert variant="destructive">{errorMessage(invite.error)}</Alert>
      )}
      <DialogFooter>
        <Button
          variant="outline"
          disabled={invite.isPending}
          onClick={onCancel}
        >
          {strings.common.cancel}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {invite.isPending ? strings.common.working : strings.operators.invite}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function InviteOperatorDialog() {
  const [open, setOpen] = useState(false);
  const { secret: url, revealValue, forget } = useSecretReveal();
  const revealLink = (answer: Promise<{ readonly set_password_url: string }>) =>
    revealValue(answer, (created) => created.set_password_url);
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
      locked={url !== null}
      trigger={
        <Button onClick={() => setOpen(true)}>
          <PlusIcon className="size-4" />
          {strings.operators.invite}
        </Button>
      }
    >
      {url === null ? (
        <InviteForm revealLink={revealLink} onCancel={close} />
      ) : (
        <LinkReveal url={url} onDone={close} />
      )}
    </SecretRevealDialog>
  );
}
