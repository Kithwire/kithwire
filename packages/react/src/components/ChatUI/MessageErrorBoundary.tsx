import { Component, type ReactNode } from "react";
import type { Message } from "@kithwire/chat-core";
import { UnknownMessage } from "../MessageContent/UnknownMessage";

interface Props {
  message: Message;
  children: ReactNode;
}

/**
 * Contains a render error to its own row: a card renderer that throws on
 * unexpected metadata shows the unknown-message fallback, and the rest of
 * the conversation keeps rendering. React still reports the error.
 */
export class MessageErrorBoundary extends Component<
  Props,
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <UnknownMessage message={this.props.message} />
    ) : (
      this.props.children
    );
  }
}
