import React from "react";
import type { Message } from "@kithwire/chat-core";
import { AttachmentMessage } from "./AttachmentMessage";
export function FileMessage({ message }: { message: Message }) {
  return (
    <div data-testid="file-message">
      <AttachmentMessage message={message} />
    </div>
  );
}
