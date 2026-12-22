"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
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
import { strings } from "@/strings";

export function AddParticipantDialog({
  app,
  channelId,
}: {
  app: string;
  channelId: string;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState("");
  const add = useMutation({
    mutationFn: () =>
      client.addParticipant(app, channelId, {
        user_id: userId.trim(),
        role: role.trim(),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: keys.participants(app, channelId),
      });
      toast(strings.channels.participantAddedToast, "success");
      setOpen(false);
      setUserId("");
      setRole("");
    },
  });
  const handleOpenChange = (next: boolean) => {
    if (!next && add.isPending) return;
    setOpen(next);
    setUserId("");
    setRole("");
    add.reset();
  };
  const canSubmit =
    userId.trim() !== "" && role.trim() !== "" && !add.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) add.mutate();
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <Button size="sm" onClick={() => handleOpenChange(true)}>
        <PlusIcon className="size-3.5" />
        {strings.channels.addParticipant}
      </Button>
      <DialogContent>
        <form className="grid gap-3" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{strings.channels.addParticipantTitle}</DialogTitle>
            <DialogDescription>
              {strings.channels.addParticipantDescription}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="participant-user">{strings.channels.userId}</Label>
            <Input
              id="participant-user"
              required
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="participant-role">{strings.channels.role}</Label>
            <Input
              id="participant-role"
              required
              value={role}
              onChange={(event) => setRole(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {strings.channels.roleHint}
            </p>
          </div>
          {add.isError && (
            <Alert variant="destructive">{errorMessage(add.error)}</Alert>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={add.isPending}
              onClick={() => handleOpenChange(false)}
            >
              {strings.common.cancel}
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {add.isPending
                ? strings.common.working
                : strings.channels.addParticipant}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
