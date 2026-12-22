import {
  KithwireChannel,
  type KithwireChannelComposerProps,
} from "@kithwire/chat-react";
import { useState } from "react";

// #region slots
function Composer({
  send,
  startTyping,
  stopTyping,
  disabled,
}: KithwireChannelComposerProps) {
  const [draft, setDraft] = useState("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim() === "") return;
        send({ content: draft });
        stopTyping();
        setDraft("");
      }}
    >
      <input
        value={draft}
        disabled={disabled}
        onChange={(event) => {
          setDraft(event.target.value);
          if (event.target.value === "") stopTyping();
          else startTyping();
        }}
      />
      <button type="submit" disabled={disabled}>
        Send
      </button>
    </form>
  );
}

export function SupportChannel({ channelId }: { channelId: string }) {
  return (
    <KithwireChannel
      channelId={channelId}
      renderHeader={({ channel }) => (
        <h2>{String(channel.metadata.subject ?? "Support")}</h2>
      )}
      renderComposer={(composer) => <Composer {...composer} />}
      onBeforeSendMessage={(params) => ({
        ...params,
        metadata: { ...params.metadata, source: "web" },
      })}
      onSendFailed={(error) => console.warn("Not sent", error)}
    />
  );
}
// #endregion
