"use client";

import { useEffect, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { useToast } from "@/components/ui/toast";
import { strings } from "@/strings";
import { Input } from "./ui/input";
import { Button } from "./ui/button";

const RESET_MS = 2000;

async function writeClipboard(value: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to legacy selection copy.
    }
  }
  if (typeof document === "undefined") return false;
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    return typeof document.execCommand === "function"
      ? document.execCommand("copy")
      : false;
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
  }
}

/** A read-only value with a copy button; for secrets and set-password links. */
export function CopyField({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setStatus("idle");
    clearTimeout(timer.current);
  }, [value]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    const ok = await writeClipboard(value);
    setStatus(ok ? "copied" : "failed");
    if (ok) {
      timer.current = setTimeout(() => setStatus("idle"), RESET_MS);
    }
  };

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          aria-label={label}
          value={value}
          onFocus={(event) => event.currentTarget.select()}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-muted/50 px-2.5 font-mono text-xs"
        />
        <Button variant="outline" size="sm" onClick={copy}>
          {status === "copied" ? (
            <CheckIcon className="size-3.5" />
          ) : (
            <CopyIcon className="size-3.5" />
          )}
          {status === "copied" ? strings.common.copied : strings.common.copy}
        </Button>
      </div>
      <span className="sr-only" aria-live="polite">
        {status === "copied" ? strings.common.copied : ""}
      </span>
      {status === "failed" && (
        <p role="alert" className="text-xs text-error">
          {strings.common.copyFailed}
        </p>
      )}
    </div>
  );
}

/** Compact one-click copy button for entity IDs, prefixes, URLs, and request IDs. */
export function CopyIdButton({
  value,
  label = strings.common.copy,
}: {
  value: string;
  label?: string;
}) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const { toast } = useToast();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    clearTimeout(timer.current);
    const ok = await writeClipboard(value);
    if (ok) {
      setStatus("copied");
      timer.current = setTimeout(() => setStatus("idle"), RESET_MS);
    } else {
      setStatus("failed");
      toast(strings.common.copyFailed, "destructive");
      timer.current = setTimeout(() => setStatus("idle"), RESET_MS);
    }
  };
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={copy}
      title={status === "copied" ? strings.common.copied : label}
      aria-label={
        status === "copied" ? strings.common.copied : `${label}: ${value}`
      }
      className="size-6 shrink-0 rounded text-muted-foreground [&_svg]:size-3.5"
    >
      {status === "copied" ? (
        <CheckIcon className="size-3.5 text-status-success-fg" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
    </Button>
  );
}
