import { type ReactNode, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  AGENT_ACTIVITY_KEY,
  AGENT_REASONING_KEY,
  builtinCardRenderers,
  CardRegistry,
  type CardRenderProps,
  type ChatClient,
  KithwireChatProvider,
  type StreamActivityItem,
  useUserNames,
} from "@kithwire/chat-react-native";

declare const client: ChatClient;

// #region custom-card
function RefundRequestCard({
  metadata,
  content,
  actions,
  currentUserId,
  senderIsAgent,
  onAction,
}: CardRenderProps) {
  const [error, setError] = useState<string | null>(null);
  const nameOf = useUserNames();
  const latest = actions[actions.length - 1];
  return (
    <View style={{ padding: 12 }}>
      <Text style={{ fontWeight: "600" }}>
        {typeof metadata.title === "string" ? metadata.title : content}
      </Text>
      {senderIsAgent && <Text>Suggested by an agent</Text>}
      <Text>{typeof metadata.body === "string" ? metadata.body : ""}</Text>
      <Pressable
        accessibilityRole="button"
        disabled={latest !== undefined}
        onPress={() =>
          onAction("approve").catch((e: Error) => setError(e.message))
        }
      >
        <Text>Approve</Text>
      </Pressable>
      {latest && (
        <Text>
          {latest.userId === currentUserId
            ? "You"
            : (nameOf(latest.userId) ?? "Someone")}{" "}
          answered: {latest.action}
        </Text>
      )}
      {error && <Text accessibilityRole="alert">{error}</Text>}
    </View>
  );
}

// Outside the component, so the map keeps its identity between renders.
const cardRenderers = {
  ...builtinCardRenderers, // link previews, action cards, Agent Input
  refund_request: RefundRequestCard,
};

function ChatRoot(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider
      client={client}
      userId={props.userId}
      cardRenderers={cardRenderers}
    >
      {props.children}
    </KithwireChatProvider>
  );
}
// #endregion

// #region registry
const registry = CardRegistry.fromMap({ refund_request: RefundRequestCard });
registry.register("order_summary", RefundRequestCard);
registry.has("refund_request"); // true
registry.get("refund_request"); // the renderer
// A second argument is a registry to fall back to for unregistered types.
const scoped = CardRegistry.fromMap(
  { order_summary: RefundRequestCard },
  registry,
);
// #endregion

// #region agent-renderers
const withAgentRenderers = {
  refund_request: RefundRequestCard, // an ordinary custom card
  // "agent.reasoning": `content` is the reasoning text.
  [AGENT_REASONING_KEY]: ({ content, message }: CardRenderProps) => (
    <Text style={{ opacity: message.sendingStatus === "pending" ? 0.7 : 1 }}>
      {content}
    </Text>
  ),
  // "agent.activity": `metadata.activity` is the parsed item list.
  [AGENT_ACTIVITY_KEY]: ({ metadata }: CardRenderProps) => (
    <View>
      {(metadata.activity as StreamActivityItem[]).map((item) => (
        <Text key={item.id}>
          {item.status}: {item.label}
        </Text>
      ))}
    </View>
  ),
};
// #endregion

export { ChatRoot, scoped, withAgentRenderers };
