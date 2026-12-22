import React, { type ReactNode } from "react";

interface Props {
  header: ReactNode;
  messageList: ReactNode;
  input: ReactNode;
  className?: string;
}

export function ChatUIView({ header, messageList, input, className }: Props) {
  return (
    <div
      data-testid="chat-ui"
      className={["kithwire-chat-ui-chat-uiview-1", className]
        .filter(Boolean)
        .join(" ")}
    >
      {header}
      <div className={"kithwire-chat-ui-chat-uiview-2"}>{messageList}</div>
      {input}
    </div>
  );
}
