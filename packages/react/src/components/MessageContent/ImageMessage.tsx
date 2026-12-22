import React from "react";
import type { Message } from "@kithwire/chat-core";
import { AttachmentMessage } from "./AttachmentMessage";
export function ImageMessage({ message }: { message: Message }) {
  return (
    <div data-testid="image-message">
      <AttachmentMessage message={message} />
    </div>
  );
}
