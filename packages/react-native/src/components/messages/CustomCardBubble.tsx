import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import { useTheme } from "../../providers/ThemeProvider";
import type { ChatTheme } from "../../theme/types";
import React, { createElement } from "react";
import { View, Text, StyleSheet } from "react-native";
import {
  buildCardRenderProps,
  isVisibleTo,
  type Message,
} from "@kithwire/chat-core";
import { useCardRegistry } from "../cards/card-registry-context";
import { useOptionalKithwireChatContext } from "../../providers/ChatProvider";
import type { LegacyCardActionHandler } from "../cards/types";

interface Props {
  message: Message;
  /**
   * The sender's `Participant.isAgent`, passed on to the renderer as
   * `senderIsAgent`. Never read from the message: any member can write
   * `metadata.agent`.
   */
  senderIsAgent?: boolean;
  /** Optional application callback, invoked alongside the gateway send. */
  onAction?: LegacyCardActionHandler;
}

export function CustomCardBubble({
  message,
  senderIsAgent = false,
  onAction,
}: Props) {
  const styles = makeStyles(useTheme());
  const registry = useCardRegistry();
  const ctx = useOptionalKithwireChatContext();
  const currentUserId = ctx?.currentUserId;
  // Belt-and-braces: MessageRenderer and the MessageList already skip hidden
  // messages, but this component is exported for products that compose
  // bubbles themselves.
  if (!isVisibleTo(message, currentUserId)) return null;
  const customType = message.customType;
  const renderer =
    customType === undefined ? undefined : registry?.cardFor(customType);

  if (customType !== undefined && renderer) {
    // Rendered as an element (not called inline) so a renderer may hold its
    // own state, e.g. an in-flight or failed onAction.
    return createElement(
      renderer,
      buildCardRenderProps({
        message,
        customType,
        client: ctx?.client,
        currentUserId,
        senderIsAgent,
        onAction,
      }),
    );
  }

  return (
    <View testID="custom-card-fallback" style={styles.container}>
      <Text style={styles.text}>{message.content}</Text>
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: { padding: 8 },
    text: { fontSize: 16, color: theme.palette.text },
  }),
);
