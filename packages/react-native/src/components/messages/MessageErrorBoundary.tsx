import React, { Component, type ReactNode } from "react";
import type { Message } from "@kithwire/chat-core";
import { UnknownMessage } from "./UnknownMessage";

interface Props {
  message: Message;
  children: ReactNode;
}

interface State {
  failed: boolean;
}

/** Isolates a throwing row or custom card renderer so the timeline stays usable. */
export class MessageErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  override componentDidUpdate(prevProps: Props): void {
    if (this.state.failed && prevProps.message !== this.props.message) {
      this.setState({ failed: false });
    }
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return <UnknownMessage message={this.props.message} />;
    }
    return this.props.children;
  }
}
