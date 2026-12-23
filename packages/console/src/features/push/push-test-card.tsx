"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { PushTestResult } from "@/api/types";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";
import { pushErrorText } from "./push-errors";

function TestResult({ result }: { result: PushTestResult }) {
  if (result.devices.length === 0)
    return (
      <Alert variant="warning" live="polite">
        {strings.push.testNoDevices}
      </Alert>
    );
  return (
    <ul className="grid gap-2 text-sm" role="status">
      {result.devices.map(({ platform, error }, index) => (
        // Devices have no name to tell them apart by.
        <li key={index} className="flex flex-wrap items-center gap-2">
          <span className="font-medium">
            {strings.push.platforms[platform]}
          </span>
          {error === null ? (
            <Badge variant="success">{strings.push.testAccepted}</Badge>
          ) : (
            <>
              <Badge variant="destructive">{strings.push.testFailed}</Badge>
              <span className="text-muted-foreground">
                {pushErrorText(error)}
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Sends one User's devices a test notification and shows each answer. */
export function PushTestCard({ app }: { app: string }) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const [userId, setUserId] = useState("");
  const test = useMutation({
    mutationFn: (user: string) => client.testPush(app, user),
    // The status card shows how the last push fared, this one included.
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: keys.push(app) }),
  });
  const canSubmit = userId.trim() !== "" && !test.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) test.mutate(userId.trim());
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{strings.push.testTitle}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <p className="text-sm text-muted-foreground">{strings.push.testBody}</p>
        <form className="flex flex-wrap items-end gap-2" onSubmit={submit}>
          <div className="grid min-w-0 flex-[1_1_16rem] gap-1.5">
            <Label htmlFor="push-test-user">{strings.push.testUser}</Label>
            <Input
              id="push-test-user"
              maxLength={128}
              value={userId}
              onChange={(event) => setUserId(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={!canSubmit}>
            {test.isPending ? strings.push.testing : strings.push.testSend}
          </Button>
        </form>
        {test.isError && (
          <Alert variant="destructive">{errorMessage(test.error)}</Alert>
        )}
        {test.isSuccess && <TestResult result={test.data} />}
      </CardContent>
    </Card>
  );
}
