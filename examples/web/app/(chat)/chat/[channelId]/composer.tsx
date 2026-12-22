import { type ChangeEvent, type KeyboardEvent, useRef, useState } from "react";
import {
  KithwireIcon,
  useTypingIndicator,
  useUpload,
} from "@kithwire/chat-react";

const MAX_INPUT_HEIGHT = 132;

/** Text input with typing signals, an attachment picker and a send button. */
export function Composer({
  channelId,
  connected,
  onSend,
}: {
  channelId: string;
  connected: boolean;
  onSend: (text: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { startTyping, stopTyping } = useTypingIndicator(channelId);
  const { uploading, error: uploadError, uploadAndSend } = useUpload(channelId);

  function send() {
    if (!connected) return;
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
    stopTyping();
    if (textareaRef.current) textareaRef.current.style.height = "auto";
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      send();
    }
  }

  function handleInput(event: ChangeEvent<HTMLTextAreaElement>) {
    const value = event.target.value;
    setDraft(value);
    if (value.length > 0) startTyping();
    else stopTyping();
    const element = event.target;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_INPUT_HEIGHT)}px`;
  }

  return (
    <>
      {uploadError && (
        <div className="reconnect-banner" role="alert">
          {uploadError}
        </div>
      )}
      <div className="composer kithwire-composer">
        <AttachButton
          disabled={!connected}
          uploading={uploading}
          onFile={uploadAndSend}
        />
        <textarea
          ref={textareaRef}
          placeholder="Message"
          aria-label="Message"
          className="kithwire-composer-input"
          value={draft}
          onChange={handleInput}
          onKeyDown={handleKeyDown}
          onBlur={stopTyping}
          disabled={!connected}
          rows={1}
        />
        <button
          type="button"
          aria-label="Send message"
          className="kithwire-composer-send"
          onClick={(event) => {
            // A successful send disables this button. Keep keyboard focus in chat.
            if (event?.detail === 0) textareaRef.current?.focus();
            send();
          }}
          disabled={!draft.trim() || !connected}
        >
          <KithwireIcon name="send" />
        </button>
      </div>
    </>
  );
}

function AttachButton({
  disabled,
  uploading,
  onFile,
}: {
  disabled: boolean;
  uploading: boolean;
  onFile: (file: File) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    onFile(file);
    event.target.value = "";
  }
  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx"
        onChange={handleFileSelect}
        style={{ display: "none" }}
      />
      <button
        type="button"
        aria-label={uploading ? "Uploading attachment" : "Attach file"}
        aria-busy={uploading || undefined}
        className="kithwire-composer-attach"
        onClick={() => fileInputRef.current?.click()}
        disabled={uploading || disabled}
      >
        <KithwireIcon name={uploading ? "pending" : "attach"} />
      </button>
    </>
  );
}
