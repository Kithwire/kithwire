"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useAdminClient } from "@/api/context";
import { PlusIcon } from "@/components/icons";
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
import { routes, toUrl } from "@/lib/routes";
import { strings } from "@/strings";

// The gateway's application id contract (auth/identifiers.ts APPLICATION_ID).
const APPLICATION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

function CreateApplicationForm({
  onPendingChange,
  onClose,
}: {
  onPendingChange: (pending: boolean) => void;
  onClose: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { toast } = useToast();
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const create = useMutation({
    mutationFn: () => client.createApplication({ id, name: name.trim() }),
    onMutate: () => onPendingChange(true),
    onSuccess: async (application) => {
      await queryClient.invalidateQueries({ queryKey: keys.applications });
      toast(strings.applications.createdToast, "success");
      onPendingChange(false);
      onClose();
      router.push(toUrl(routes.section("application", application.id)));
    },
    onError: () => onPendingChange(false),
  });

  useEffect(() => () => onPendingChange(false), [onPendingChange]);

  const validId = APPLICATION_ID.test(id);
  const canSubmit = validId && name.trim() !== "" && !create.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) create.mutate();
  };

  return (
    <form className="grid gap-3" onSubmit={submit}>
      <div className="grid gap-1.5">
        <Label htmlFor="application-id">{strings.applications.id}</Label>
        <Input
          id="application-id"
          required
          value={id}
          onChange={(event) => setId(event.target.value)}
          aria-invalid={id !== "" && !validId}
        />
        <p
          className={
            id !== "" && !validId
              ? "text-xs text-error"
              : "text-xs text-muted-foreground"
          }
        >
          {id !== "" && !validId
            ? strings.applications.invalidId
            : strings.applications.idHint}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="application-name">{strings.applications.name}</Label>
        <Input
          id="application-name"
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {create.isError && (
        <Alert variant="destructive">{errorMessage(create.error)}</Alert>
      )}
      <DialogFooter>
        <Button variant="outline" disabled={create.isPending} onClick={onClose}>
          {strings.common.cancel}
        </Button>
        <Button type="submit" disabled={!canSubmit}>
          {create.isPending ? strings.common.creating : strings.common.create}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CreateApplicationDialog({
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
} = {}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = controlledOnOpenChange ?? setUncontrolledOpen;
  const [openCount, setOpenCount] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  const pendingRef = useRef(false);
  const setPending = useCallback((pending: boolean) => {
    pendingRef.current = pending;
  }, []);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setOpenCount((count) => count + 1);
  }

  const handleOpenChange = (next: boolean) => {
    if (!next && pendingRef.current) return;
    setOpen(next);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {!hideTrigger && (
        <Button onClick={() => handleOpenChange(true)}>
          <PlusIcon className="size-4" />
          {strings.applications.create}
        </Button>
      )}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{strings.applications.createTitle}</DialogTitle>
          <DialogDescription>
            {strings.applications.createDescription}
          </DialogDescription>
        </DialogHeader>
        {open && (
          <CreateApplicationForm
            key={openCount}
            onPendingChange={setPending}
            onClose={() => handleOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
