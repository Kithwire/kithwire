"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { User } from "@/api/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

const FIELD_ID = "user-rate-limit-multiplier";

/** An unsaved value, and the User and server value it was typed over. */
interface Edit {
  userId: string;
  base: number;
  value: string;
}

/**
 * The User's rate limit multiplier, editable with `users.rate_limits`. The
 * field shows the server's value; an editor's unsaved value is kept only
 * while the User and the server's value are those it was typed over.
 */
export function UserRateLimit({
  app,
  user,
  canWrite,
}: {
  app: string;
  user: User;
  canWrite: boolean;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [edit, setEdit] = useState<Edit | null>(null);
  const draft =
    canWrite &&
    edit !== null &&
    edit.userId === user.id &&
    edit.base === user.rate_limit_multiplier
      ? edit.value
      : String(user.rate_limit_multiplier);
  const save = useMutation({
    mutationFn: (multiplier: number) =>
      client.upsertUser(app, user.id, { rate_limit_multiplier: multiplier }),
    onSuccess: (updated) => {
      setEdit(null);
      queryClient.setQueryData(keys.user(app, user.id), updated);
      toast(strings.users.rateLimitSaved, "success");
      return queryClient.invalidateQueries({ queryKey: keys.users(app) });
    },
  });
  const resetSave = save.reset;
  useEffect(() => {
    resetSave();
  }, [app, user.id, resetSave]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(Number(draft));
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{strings.users.rateLimits}</CardTitle>
      </CardHeader>
      <CardContent>
        <form className="grid max-w-xl gap-3" onSubmit={submit}>
          <div className="grid gap-1.5">
            <Label htmlFor={FIELD_ID}>
              {strings.users.rateLimitMultiplier}
            </Label>
            <Input
              id={FIELD_ID}
              type="number"
              min={1}
              max={100}
              step={1}
              required
              value={draft}
              readOnly={!canWrite}
              className="tabular-nums"
              onChange={(event) => {
                if (save.isSuccess || save.isError) save.reset();
                setEdit({
                  userId: user.id,
                  base: user.rate_limit_multiplier,
                  value: event.target.value,
                });
              }}
            />
            <p className="text-xs text-muted-foreground">
              {strings.users.rateLimitMultiplierHint}
            </p>
          </div>
          {save.isError && (
            <Alert variant="destructive">{errorMessage(save.error)}</Alert>
          )}
          {canWrite && (
            <div>
              <Button type="submit" disabled={save.isPending}>
                {save.isPending ? strings.common.saving : strings.common.save}
              </Button>
            </div>
          )}
        </form>
      </CardContent>
    </Card>
  );
}
