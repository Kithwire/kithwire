import React, { createElement } from "react";
import { View, Text, StyleSheet } from "react-native";
import {
  buildCardRenderProps,
  isStreamActivityItems,
  isStreamPlaceholder,
  type Message,
} from "@kithwire/chat-core";
import { useCardRegistry } from "../cards/card-registry-context";
import { useOptionalKithwireChatContext } from "../../providers/ChatProvider";
import { useTheme } from "../../providers/ThemeProvider";
import { useLocalization } from "../../localization/provider";
import { cacheThemeStyles } from "../../theme/cacheThemeStyles";
import type { ChatTheme } from "../../theme/types";
import type { CardRenderer } from "../cards/types";
import {
  AGENT_ACTIVITY_KEY,
  AGENT_REASONING_KEY,
  buildActivityRenderProps,
  buildReasoningRenderProps,
  resolveAgentExtras,
  resolveAgentRenderer,
} from "../cards/agent-renderers";
import { ReasoningPanel } from "./ReasoningPanel";
import { ActivityList } from "./ActivityList";

interface Props {
  message: Message;
  /** Whether the sender is an Agent participant (`Participant.isAgent`). */
  senderIsAgent?: boolean;
}

const defaultReasoningRenderer: CardRenderer = ({
  content,
  message,
  metadata,
}) => (
  <ReasoningPanel
    reasoning={content}
    streaming={
      metadata["streaming"] === true ||
      (message.sendingStatus === "pending" && isStreamPlaceholder(message))
    }
  />
);

const defaultActivityRenderer: CardRenderer = ({ metadata }) => {
  const items = metadata["activity"];
  return <ActivityList items={isStreamActivityItems(items) ? items : []} />;
};

/**
 * Reasoning panel, activity list, and streaming affordance for Agent messages,
 * live (`metadata.stream`) or persisted (`metadata.reasoning` / `metadata.activity`).
 * Renders nothing for non-agent messages.
 */
export function AgentStreamExtras({ message, senderIsAgent = false }: Props) {
  const registry = useCardRegistry();
  const ctx = useOptionalKithwireChatContext();
  const styles = makeStyles(useTheme());
  const strings = useLocalization();
  const extras = resolveAgentExtras(message, senderIsAgent);
  if (!extras) return null;
  const card = buildCardRenderProps({
    message,
    customType: AGENT_REASONING_KEY,
    client: ctx?.client,
    currentUserId: ctx?.currentUserId,
    senderIsAgent,
  });

  const renderReasoning = resolveAgentRenderer(
    registry,
    AGENT_REASONING_KEY,
    defaultReasoningRenderer,
  );
  const renderActivity = resolveAgentRenderer(
    registry,
    AGENT_ACTIVITY_KEY,
    defaultActivityRenderer,
  );

  const reasoningProps =
    extras.reasoning !== undefined
      ? buildReasoningRenderProps(message, extras.reasoning, card)
      : null;

  return (
    <View testID="agent-extras" style={styles.container}>
      {reasoningProps !== null &&
        createElement(renderReasoning, {
          ...reasoningProps,
          metadata: { ...reasoningProps.metadata, streaming: extras.streaming },
        })}
      {extras.activity !== undefined &&
        createElement(
          renderActivity,
          buildActivityRenderProps(message, extras.activity, card),
        )}
      {extras.streaming && (
        <Text testID="stream-affordance" style={styles.streaming}>
          {strings.STREAMING}
        </Text>
      )}
    </View>
  );
}

const makeStyles = cacheThemeStyles((theme: ChatTheme) =>
  StyleSheet.create({
    container: { alignSelf: "stretch" },
    streaming: {
      marginTop: 2,
      color: theme.palette.textMuted,
      fontSize: theme.typography.fontSize.small,
      fontFamily: theme.typography.fontFamily,
    },
  }),
);
