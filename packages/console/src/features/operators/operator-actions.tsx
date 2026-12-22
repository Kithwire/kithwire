"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { Operator, RoleGrant } from "@/api/types";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MoreHorizontalIcon } from "@/components/icons";
import { SecretRevealDialog } from "@/components/secret-reveal";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/components/ui/toast";
import { useSecretReveal } from "@/hooks/use-secret-reveal";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { LinkReveal } from "./invite-operator-dialog";
import { RolesEditor } from "./roles-editor";

function useOperatorUpdate(operatorId: string) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: { roles?: RoleGrant[]; disabled?: boolean }) =>
      client.updateOperator(operatorId, changes),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: keys.operators }),
  });
}

function EditRolesDialog({
  operator,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  operator: Operator;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
  const update = useOperatorUpdate(operator.id);
  const { toast } = useToast();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;
  const [roles, setRoles] = useState<RoleGrant[]>(operator.roles);
  const change = (next: boolean) => {
    if (!next && update.isPending) return;
    setOpen(next);
    if (next) {
      setRoles(operator.roles);
      update.reset();
    }
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      {!hideTrigger && (
        <Button variant="ghost" size="sm" onClick={() => change(true)}>
          {strings.operators.editRoles}
        </Button>
      )}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{strings.operators.editRolesTitle}</DialogTitle>
          <DialogDescription>{operator.email}</DialogDescription>
        </DialogHeader>
        <RolesEditor value={roles} onChange={setRoles} />
        {update.isError && (
          <Alert variant="destructive">{errorMessage(update.error)}</Alert>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={update.isPending}
            onClick={() => change(false)}
          >
            {strings.common.cancel}
          </Button>
          <Button
            disabled={update.isPending}
            onClick={() =>
              update.mutate(
                { roles },
                {
                  onSuccess: () => {
                    toast(strings.operators.rolesUpdatedToast, "success");
                    setOpen(false);
                  },
                },
              )
            }
          >
            {update.isPending ? strings.common.saving : strings.common.save}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirms before issuing a new reset link because existing outstanding links
 * are immediately voided, then shows the new link once in a locked reveal.
 */
export function ResetLinkButton({
  operator,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  operator: Operator;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
  const client = useAdminClient();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;
  const { secret: url, revealValue, forget } = useSecretReveal();
  const reset = useMutation({
    mutationFn: () =>
      revealValue(
        client.operatorResetLink(operator.id),
        (result) => result.set_password_url,
      ),
  });
  const close = () => {
    setOpen(false);
    forget();
    reset.reset();
  };
  return (
    <SecretRevealDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
        else setOpen(true);
      }}
      locked={url !== null}
      trigger={
        hideTrigger ? undefined : (
          <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
            {strings.operators.resetLink}
          </Button>
        )
      }
    >
      {url !== null ? (
        <LinkReveal url={url} onDone={close} />
      ) : (
        <>
          <DialogHeader>
            <DialogTitle>{strings.operators.resetLinkTitle}</DialogTitle>
            <DialogDescription>
              {strings.operators.resetLinkBody}
            </DialogDescription>
          </DialogHeader>
          {reset.isError && (
            <Alert variant="destructive">{errorMessage(reset.error)}</Alert>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={reset.isPending}
              onClick={close}
            >
              {strings.common.cancel}
            </Button>
            <Button
              variant="destructive"
              disabled={reset.isPending}
              onClick={() => reset.mutate()}
            >
              {reset.isPending
                ? strings.common.working
                : strings.operators.resetLinkConfirm}
            </Button>
          </DialogFooter>
        </>
      )}
    </SecretRevealDialog>
  );
}

export function OperatorActions({ operator }: { operator: Operator }) {
  const update = useOperatorUpdate(operator.id);
  const { toast } = useToast();
  const [resetOpen, setResetOpen] = useState(false);
  const [disableOpen, setDisableOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const disabled = operator.disabled_at !== null;

  if (operator.is_owner) {
    if (disabled) return null;
    return (
      <div className="flex justify-end gap-1">
        <ResetLinkButton operator={operator} />
      </div>
    );
  }

  if (disabled) {
    return (
      <div className="flex justify-end gap-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={update.isPending}
          onClick={() =>
            update.mutate(
              { disabled: false },
              {
                onSuccess: () =>
                  toast(strings.operators.enabledToast, "success"),
                onError: (err) => toast(errorMessage(err), "destructive"),
              },
            )
          }
        >
          {strings.operators.enable}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-end gap-1">
      <EditRolesDialog operator={operator} />
      <DropdownMenu>
        <DropdownMenuTrigger
          ref={menuTriggerRef}
          className={buttonVariants({
            variant: "ghost",
            size: "icon",
            className: "size-7",
          })}
          aria-label={`${strings.common.moreActions} ${operator.email}`}
        >
          <MoreHorizontalIcon className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setResetOpen(true)}>
            {strings.operators.resetLink}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onClick={() => setDisableOpen(true)}>
            {strings.operators.disable}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ResetLinkButton
        operator={operator}
        open={resetOpen}
        onOpenChange={setResetOpen}
        hideTrigger
      />
      <ConfirmDialog
        open={disableOpen}
        onOpenChange={setDisableOpen}
        title={strings.operators.disableTitle}
        description={strings.operators.disableBody}
        confirmLabel={strings.operators.disable}
        returnFocusTo={menuTriggerRef}
        onConfirm={async () => {
          await update.mutateAsync({ disabled: true });
          toast(strings.operators.disabledToast, "success");
        }}
      />
    </div>
  );
}
