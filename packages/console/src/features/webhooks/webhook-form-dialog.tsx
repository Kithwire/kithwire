"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useAdminClient } from "@/api/context";
import {
  type NewWebhook,
  WEBHOOK_EVENT_TYPES,
  type Webhook,
  type WebhookEventType,
} from "@/api/types";
import { PlusIcon } from "@/components/icons";
import { SecretReveal, SecretRevealDialog } from "@/components/secret-reveal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import { useSecretReveal } from "@/hooks/use-secret-reveal";
import { errorMessage } from "@/lib/format";
import { keys } from "@/lib/query-keys";
import { strings } from "@/strings";

export const WEBHOOK_SECRET_TEXT = {
  title: strings.webhooks.secretTitle,
  warning: strings.webhooks.secretWarning,
  done: strings.webhooks.secretDone,
};

interface Draft {
  url: string;
  description: string;
  events: ReadonlySet<WebhookEventType>;
  includeContent: boolean;
}

const EMPTY: Draft = {
  url: "",
  description: "",
  events: new Set(["message.new"]),
  includeContent: false,
};

const draftOf = (webhook: Webhook): Draft => ({
  url: webhook.url,
  description: webhook.description,
  events: new Set(webhook.events),
  includeContent: webhook.include_content,
});

/**
 * What the form sends. `include_content` is sent only by an Operator who may
 * read content: the gateway refuses it from anyone else.
 */
const bodyOf = (draft: Draft, canSendContent: boolean): NewWebhook => ({
  url: draft.url.trim(),
  description: draft.description.trim(),
  events: WEBHOOK_EVENT_TYPES.filter((type) => draft.events.has(type)),
  ...(canSendContent ? { include_content: draft.includeContent } : {}),
});

function EventsPicker({
  value,
  onChange,
}: {
  value: ReadonlySet<WebhookEventType>;
  onChange: (events: ReadonlySet<WebhookEventType>) => void;
}) {
  const flip = (type: WebhookEventType) => {
    const next = new Set(value);
    if (next.has(type)) next.delete(type);
    else next.add(type);
    onChange(next);
  };
  return (
    <fieldset className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-1 rounded-md border p-2">
      <legend className="px-1 text-xs font-medium">
        {strings.webhooks.events}
      </legend>
      {WEBHOOK_EVENT_TYPES.map((type) => (
        <label
          key={type}
          className="flex min-h-8 min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted/50"
        >
          <Checkbox
            checked={value.has(type)}
            onCheckedChange={() => flip(type)}
          />
          <span className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
            {type}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function ContentChoice({
  id,
  draft,
  canSendContent,
  onChange,
}: {
  id: string;
  draft: Draft;
  canSendContent: boolean;
  onChange: (draft: Draft) => void;
}) {
  const controlId = `${id}-include-content`;
  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-2 text-sm">
        <Checkbox
          id={controlId}
          checked={draft.includeContent}
          disabled={!canSendContent}
          onCheckedChange={(checked) =>
            onChange({ ...draft, includeContent: checked === true })
          }
        />
        <Label htmlFor={controlId} className="cursor-pointer font-normal">
          {strings.webhooks.includeContent}
        </Label>
      </div>
      <p className="text-xs text-muted-foreground">
        {canSendContent
          ? strings.webhooks.includeContentHint
          : strings.webhooks.includeContentDenied}
      </p>
    </div>
  );
}

function WebhookFields({
  id,
  draft,
  canSendContent,
  onChange,
}: {
  id: string;
  draft: Draft;
  canSendContent: boolean;
  onChange: (draft: Draft) => void;
}) {
  return (
    <>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-url`}>{strings.webhooks.url}</Label>
        <Input
          id={`${id}-url`}
          type="url"
          required
          value={draft.url}
          onChange={(event) => onChange({ ...draft, url: event.target.value })}
        />
        <p className="text-xs text-muted-foreground">
          {strings.webhooks.urlHint}
        </p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-description`}>
          {strings.webhooks.description}
        </Label>
        <Input
          id={`${id}-description`}
          maxLength={200}
          value={draft.description}
          onChange={(event) =>
            onChange({ ...draft, description: event.target.value })
          }
        />
      </div>
      <EventsPicker
        value={draft.events}
        onChange={(events) => onChange({ ...draft, events })}
      />
      {draft.events.size === 0 && (
        <p className="text-xs text-muted-foreground">
          {strings.webhooks.eventsRequired}
        </p>
      )}
      <ContentChoice
        id={id}
        draft={draft}
        canSendContent={canSendContent}
        onChange={onChange}
      />
    </>
  );
}

function FormFooter({
  submitLabel,
  disabled,
  cancelDisabled = false,
  onCancel,
}: {
  submitLabel: string;
  disabled: boolean;
  cancelDisabled?: boolean;
  onCancel: () => void;
}) {
  return (
    <DialogFooter>
      <Button variant="outline" disabled={cancelDisabled} onClick={onCancel}>
        {strings.common.cancel}
      </Button>
      <Button type="submit" disabled={disabled}>
        {submitLabel}
      </Button>
    </DialogFooter>
  );
}

function CreateForm({
  app,
  canSendContent,
  reveal,
  onCancel,
}: {
  app: string;
  canSendContent: boolean;
  // Takes the creation's answer and keeps its secret for the reveal.
  reveal: (created: Promise<{ readonly secret: string }>) => Promise<void>;
  onCancel: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const create = useMutation({
    // The secret goes to the reveal and nowhere else: the mutation resolves
    // without it.
    mutationFn: () =>
      reveal(client.createWebhook(app, bodyOf(draft, canSendContent))),
    onSuccess: () => {
      toast(strings.webhooks.createdToast, "success");
      return queryClient.invalidateQueries({ queryKey: keys.webhooks(app) });
    },
  });
  const canSubmit =
    draft.url.trim() !== "" && draft.events.size > 0 && !create.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) create.mutate();
  };
  return (
    <form className="grid gap-3" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{strings.webhooks.createTitle}</DialogTitle>
        <DialogDescription>
          {strings.webhooks.createDescription}
        </DialogDescription>
      </DialogHeader>
      <WebhookFields
        id="webhook-new"
        draft={draft}
        canSendContent={canSendContent}
        onChange={setDraft}
      />
      {create.isError && (
        <Alert variant="destructive">{errorMessage(create.error)}</Alert>
      )}
      <FormFooter
        submitLabel={
          create.isPending ? strings.common.creating : strings.common.create
        }
        disabled={!canSubmit}
        onCancel={onCancel}
      />
    </form>
  );
}

/** Creates an endpoint, then shows its signing secret once. */
export function CreateWebhookDialog({
  app,
  canSendContent,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  app: string;
  canSendContent: boolean;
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

  // Dismissed while the creation was in flight, its secret is dropped: the
  // endpoint exists, and its secret can be rolled.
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
            {strings.webhooks.create}
          </Button>
        )
      }
    >
      {open &&
        (secret === null ? (
          <CreateForm
            key={openCount}
            app={app}
            canSendContent={canSendContent}
            reveal={reveal}
            onCancel={close}
          />
        ) : (
          <SecretReveal
            secret={secret}
            onDone={close}
            text={WEBHOOK_SECRET_TEXT}
          />
        ))}
    </SecretRevealDialog>
  );
}

function EditWebhookForm({
  app,
  webhook,
  canSendContent,
  onPendingChange,
  onClose,
}: {
  app: string;
  webhook: Webhook;
  canSendContent: boolean;
  onPendingChange: (pending: boolean) => void;
  onClose: () => void;
}) {
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<Draft>(() => draftOf(webhook));
  const update = useMutation({
    mutationFn: () =>
      client.updateWebhook(app, webhook.id, bodyOf(draft, canSendContent)),
    onMutate: () => onPendingChange(true),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: keys.webhooks(app) }),
        queryClient.invalidateQueries({
          queryKey: keys.webhook(app, webhook.id),
        }),
      ]);
      toast(strings.webhooks.updatedToast, "success");
      onPendingChange(false);
      onClose();
    },
    onError: () => onPendingChange(false),
  });

  useEffect(() => () => onPendingChange(false), [onPendingChange]);

  const canSubmit =
    draft.url.trim() !== "" && draft.events.size > 0 && !update.isPending;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) update.mutate();
  };

  return (
    <form className="grid gap-3" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>{strings.webhooks.editTitle}</DialogTitle>
        <DialogDescription>{webhook.url}</DialogDescription>
      </DialogHeader>
      <WebhookFields
        id={`webhook-${webhook.id}`}
        draft={draft}
        canSendContent={canSendContent}
        onChange={setDraft}
      />
      {update.isError && (
        <Alert variant="destructive">{errorMessage(update.error)}</Alert>
      )}
      <FormFooter
        submitLabel={
          update.isPending ? strings.common.saving : strings.common.save
        }
        disabled={!canSubmit}
        cancelDisabled={update.isPending}
        onCancel={onClose}
      />
    </form>
  );
}

/** Changes an endpoint's URL, description, events and content choice. */
export function EditWebhookDialog({
  app,
  webhook,
  canSendContent,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  hideTrigger = false,
}: {
  app: string;
  webhook: Webhook;
  canSendContent: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  hideTrigger?: boolean;
}) {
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
        <Button
          variant="ghost"
          size="sm"
          onClick={() => handleOpenChange(true)}
        >
          {strings.common.edit}
        </Button>
      )}
      <DialogContent>
        {open && (
          <EditWebhookForm
            key={openCount}
            app={app}
            webhook={webhook}
            canSendContent={canSendContent}
            onPendingChange={setPending}
            onClose={() => handleOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
