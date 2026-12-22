"use client";

import type { ReactNode } from "react";
import { CopyField } from "@/components/copy-field";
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
import { strings } from "@/strings";

export interface SecretRevealText {
  title: string;
  warning: string;
  done: string;
}

const API_KEY_TEXT: SecretRevealText = {
  title: strings.apiKeys.secretTitle,
  warning: strings.apiKeys.secretWarning,
  done: strings.apiKeys.secretDone,
};

/**
 * Shared dialog shell for one-time secrets and set-password links. While
 * `locked` (a secret is being shown), Escape, backdrop clicks, and the close
 * icon are blocked so an accidental press never loses the only copy.
 */
export function SecretRevealDialog({
  open,
  onOpenChange,
  locked,
  trigger,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locked: boolean;
  trigger?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      disablePointerDismissal={locked}
      onOpenChange={(next, details) => {
        if (!next && locked) return details.cancel();
        onOpenChange(next);
      }}
    >
      {trigger}
      <DialogContent hideClose={locked}>{children}</DialogContent>
    </Dialog>
  );
}

/** A new secret (an API key's by default): shown once, then gone when the dialog closes. */
export function SecretReveal({
  secret,
  onDone,
  text = API_KEY_TEXT,
}: {
  secret: string;
  onDone: () => void;
  text?: SecretRevealText;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{text.title}</DialogTitle>
      </DialogHeader>
      <DialogDescription render={<div />}>
        <Alert variant="warning">{text.warning}</Alert>
      </DialogDescription>
      <CopyField value={secret} label={text.title} />
      <DialogFooter>
        <Button onClick={onDone}>{text.done}</Button>
      </DialogFooter>
    </>
  );
}
