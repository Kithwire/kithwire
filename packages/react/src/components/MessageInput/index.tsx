import { useLocalization } from "../../localization/provider";
import type React from "react";
import { KithwireIcon } from "../KithwireIcon";
import { useState, useCallback, useEffect, useRef } from "react";
import type { SendMessageParams } from "@kithwire/chat-core";

function makeClientMsgId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const MAX_INPUT_HEIGHT = 132;

export interface MessageInputReplyTarget {
  content: string;
  senderName?: string;
  messageId?: number;
}

export interface MessageInputEditTarget {
  content: string;
  messageId?: number;
  /** Called instead of `onSend` when submitting an edit. */
  onSubmit?: (text: string) => void | Promise<void>;
}

interface Props {
  onSend: (params: SendMessageParams) => void;
  /**
   * Told `true` on every edit that leaves text in the draft, and `false`
   * once when that draft is sent, emptied or left: wire it to
   * `useTypingIndicator`'s `startTyping` / `stopTyping`, which throttle.
   */
  onTypingChange?: (typing: boolean) => void;
  /** Shows the attach button; called with each file the user picks. */
  onAttach?: (file: File) => void;
  /** A file is uploading: the attach button waits for it. */
  uploading?: boolean;
  /** Nothing can be written or sent. */
  disabled?: boolean;
  /** Shows a reply banner above the composer and attaches `parentId` on send. */
  replyTo?: MessageInputReplyTarget | null;
  onCancelReply?: () => void;
  /** Shows an edit banner above the composer and prefills the draft. */
  editing?: MessageInputEditTarget | null;
  onCancelEdit?: () => void;
  className?: string;
}

/** Reports a stop only after a start: leaving an untouched field says nothing. */
function useTypingReport(onTypingChange?: (typing: boolean) => void) {
  const typing = useRef(false);
  return useCallback(
    (next: boolean) => {
      if (!next && !typing.current) return;
      typing.current = next;
      onTypingChange?.(next);
    },
    [onTypingChange],
  );
}

export function MessageInput({
  onSend,
  onTypingChange,
  onAttach,
  uploading = false,
  disabled = false,
  replyTo,
  onCancelReply,
  editing,
  onCancelEdit,
  className,
}: Props) {
  const strings = useLocalization();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(editing?.content ?? "");
  const textRef = useRef(text);
  textRef.current = text;
  const [submittingEdit, setSubmittingEdit] = useState(false);
  const mountedRef = useRef(true);
  const reportTyping = useTypingReport(onTypingChange);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const editKey = editing ? (editing.messageId ?? "__edit__") : null;
  const editKeyRef = useRef(editKey);
  editKeyRef.current = editKey;
  const editingContentRef = useRef(editing?.content ?? "");
  editingContentRef.current = editing?.content ?? "";

  useEffect(() => {
    if (editKey !== null) {
      setText(editingContentRef.current);
      setSubmittingEdit(false);
      inputRef.current?.focus();
    } else {
      setSubmittingEdit(false);
    }
  }, [editKey]);

  const replyKey = replyTo ? (replyTo.messageId ?? "__reply__") : null;
  useEffect(() => {
    if (replyKey !== null) {
      inputRef.current?.focus();
    }
  }, [replyKey]);

  const handleSend = useCallback(() => {
    const trimmed = text.trim();
    if (disabled || !trimmed) return;
    if (editing) {
      if (!editing.onSubmit || submittingEdit) return;
      const submittedKey = editKey;
      const submittedRawText = text;
      const submit = editing.onSubmit;
      setSubmittingEdit(true);
      void (async () => {
        try {
          await submit(trimmed);
          if (
            !mountedRef.current ||
            editKeyRef.current !== submittedKey ||
            textRef.current !== submittedRawText
          ) {
            return;
          }
          setText("");
          reportTyping(false);
          if (inputRef.current) inputRef.current.style.height = "auto";
        } catch {
          // Preserve the user's draft when edit submission fails or rejects.
        } finally {
          if (mountedRef.current) setSubmittingEdit(false);
        }
      })();
      return;
    }
    const params: SendMessageParams = {
      content: trimmed,
      clientMsgId: makeClientMsgId(),
    };
    if (replyTo?.messageId !== undefined) {
      params.parentId = replyTo.messageId;
    }
    onSend(params);
    setText("");
    reportTyping(false);
    if (inputRef.current) inputRef.current.style.height = "auto";
  }, [
    disabled,
    text,
    editing,
    submittingEdit,
    editKey,
    replyTo,
    onSend,
    reportTyping,
  ]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  const bannerText = editing
    ? strings.EDITING(editing.content)
    : replyTo
      ? strings.REPLYING_TO(
          replyTo.senderName
            ? `${replyTo.senderName}: ${replyTo.content}`
            : replyTo.content,
        )
      : null;

  const handleCancelBanner = useCallback(() => {
    if (editing) {
      setText("");
      reportTyping(false);
      onCancelEdit?.();
    } else if (replyTo) {
      onCancelReply?.();
    }
  }, [editing, replyTo, onCancelEdit, onCancelReply, reportTyping]);

  return (
    <div
      data-testid="message-input"
      className={["kithwire-composer-wrap", className]
        .filter(Boolean)
        .join(" ")}
    >
      {bannerText !== null && (
        <div className="kithwire-composer-banner" data-testid="composer-banner">
          <span className="kithwire-composer-banner-text">{bannerText}</span>
          {(editing ? onCancelEdit : onCancelReply) && (
            <button
              type="button"
              className="kithwire-composer-banner-cancel"
              aria-label={editing ? strings.CANCEL : strings.CANCEL_REPLY}
              onClick={handleCancelBanner}
              data-testid="composer-banner-cancel"
            >
              <KithwireIcon name="close" />
            </button>
          )}
        </div>
      )}
      <div className="kithwire-message-input-1">
        {onAttach && (
          <AttachButton
            onAttach={onAttach}
            uploading={uploading}
            disabled={disabled}
          />
        )}
        <textarea
          ref={inputRef}
          aria-label={strings.MESSAGE_INPUT_PLACEHOLDER}
          rows={1}
          className={"kithwire-message-input-2"}
          value={text}
          disabled={disabled || submittingEdit}
          onChange={(e) => {
            setText(e.target.value);
            reportTyping(e.target.value.length > 0);
            e.target.style.height = "auto";
            e.target.style.height = `${Math.min(e.target.scrollHeight, MAX_INPUT_HEIGHT)}px`;
          }}
          onBlur={() => reportTyping(false)}
          onKeyDown={handleKeyDown}
          placeholder={strings.MESSAGE_INPUT_PLACEHOLDER}
          data-testid="input-field"
        />
        <button
          type="button"
          aria-label={strings.SEND_BUTTON}
          disabled={disabled || submittingEdit || !text.trim()}
          className={"kithwire-message-input-3"}
          onClick={(event) => {
            // Move keyboard focus before the empty draft disables Send.
            if (event?.detail === 0) inputRef.current?.focus();
            handleSend();
          }}
          data-testid="send-btn"
        >
          <KithwireIcon name="send" />
        </button>
      </div>
    </div>
  );
}

function AttachButton({
  onAttach,
  uploading,
  disabled,
}: {
  onAttach: (file: File) => void;
  uploading: boolean;
  disabled: boolean;
}) {
  const strings = useLocalization();
  const fileRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={fileRef}
        type="file"
        hidden
        data-testid="attach-input"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Cleared so picking the same file again is a change.
          event.target.value = "";
          if (file) onAttach(file);
        }}
      />
      <button
        type="button"
        aria-label={uploading ? strings.UPLOADING : strings.ATTACH_FILE}
        aria-busy={uploading || undefined}
        className={"kithwire-composer-attach"}
        disabled={disabled || uploading}
        onClick={() => fileRef.current?.click()}
        data-testid="attach-btn"
      >
        <KithwireIcon name={uploading ? "pending" : "attach"} />
      </button>
    </>
  );
}
