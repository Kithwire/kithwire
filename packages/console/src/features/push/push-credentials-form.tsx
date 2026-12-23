"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ChangeEvent, type FormEvent, useState } from "react";
import { useAdminClient } from "@/api/context";
import type { PushConfig } from "@/api/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

// Gateway limit (packages/gateway/src/push/credentials.ts).
export const SERVICE_ACCOUNT_MAX = 16_384;

function ContentChoice({
  checked,
  canSendContent,
  onChange,
}: {
  checked: boolean;
  canSendContent: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-2 text-sm">
        <Checkbox
          id="push-include-content"
          checked={checked}
          disabled={!canSendContent}
          onCheckedChange={(next) => onChange(next === true)}
        />
        <Label
          htmlFor="push-include-content"
          className="cursor-pointer font-normal"
        >
          {strings.push.includeContent}
        </Label>
      </div>
      <p className="text-xs text-muted-foreground">
        {canSendContent
          ? strings.push.includeContentHint
          : strings.push.includeContentDenied}
      </p>
    </div>
  );
}

/**
 * Saves a service account key file, chosen or pasted. The text lives in this
 * form alone: the mutation takes no variables, so the key never enters the
 * query cache, and it is cleared once saved.
 */
export function PushCredentialsForm({
  app,
  config,
  canSendContent,
  onDone,
}: {
  app: string;
  /** What is being replaced; null for the first credentials. */
  config: PushConfig | null;
  canSendContent: boolean;
  onDone: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [serviceAccount, setServiceAccount] = useState("");
  const [includeContent, setIncludeContent] = useState(
    config?.include_content ?? false,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      client.savePush(app, {
        service_account: serviceAccount,
        // The gateway refuses it from anyone who may not read content.
        ...(canSendContent ? { include_content: includeContent } : {}),
      }),
    onSuccess: (status) => {
      setServiceAccount("");
      queryClient.setQueryData(keys.push(app), status);
      toast(strings.push.savedToast, "success");
      onDone();
    },
  });

  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file === undefined) return;
    if (file.size > SERVICE_ACCOUNT_MAX) {
      setProblem(strings.push.fileTooLarge);
      return;
    }
    try {
      const text = await file.text();
      setProblem(null);
      setServiceAccount(text);
    } catch {
      setProblem(strings.push.fileUnreadable);
    }
  };

  const canSubmit = serviceAccount.trim() !== "" && !save.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) save.mutate();
  };

  return (
    <form className="grid max-w-2xl gap-4" onSubmit={submit}>
      <ol className="grid list-decimal gap-1 pl-5 text-sm text-muted-foreground">
        {strings.push.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className="grid gap-1.5">
        <Label htmlFor="push-file">{strings.push.file}</Label>
        <Input
          id="push-file"
          type="file"
          accept=".json,application/json"
          onChange={choose}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="push-service-account">
          {strings.push.serviceAccount}
        </Label>
        <Textarea
          id="push-service-account"
          className="min-h-40 font-mono text-xs"
          autoComplete="off"
          spellCheck={false}
          maxLength={SERVICE_ACCOUNT_MAX}
          placeholder={'{ "type": "service_account", … }'}
          value={serviceAccount}
          onChange={(event) => setServiceAccount(event.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {strings.push.serviceAccountHint}
        </p>
      </div>
      <ContentChoice
        checked={includeContent}
        canSendContent={canSendContent}
        onChange={setIncludeContent}
      />
      {problem !== null && <Alert variant="destructive">{problem}</Alert>}
      {save.isError && (
        <Alert variant="destructive">{errorMessage(save.error)}</Alert>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!canSubmit}>
          {save.isPending ? strings.common.saving : strings.push.save}
        </Button>
        {config !== null && (
          <Button
            type="button"
            variant="outline"
            disabled={save.isPending}
            onClick={onDone}
          >
            {strings.common.cancel}
          </Button>
        )}
      </div>
    </form>
  );
}
