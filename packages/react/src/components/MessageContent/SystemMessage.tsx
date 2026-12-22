import React from "react";
import type { Message } from "@kithwire/chat-core";

export function SystemMessage({ message }: { message: Message }) {
  return (
    <div
      data-testid="system-message"
      className={"kithwire-message-content-system-message-1"}
    >
      {message.content}
    </div>
  );
}
