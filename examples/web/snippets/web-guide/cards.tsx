import {
  AGENT_ACTIVITY_KEY,
  AGENT_REASONING_KEY,
  type AgentRenderer,
  builtinCardRenderers,
  type CardRenderer,
  type ChatClient,
  KithwireChatProvider,
  useMessages,
  useUserNames,
} from "@kithwire/chat-react";
import { type ReactNode, useState } from "react";

declare const client: ChatClient;

// #region custom-card
const RefundRequestCard: CardRenderer = ({
  metadata,
  content,
  actions,
  currentUserId,
  senderIsAgent,
  onAction,
}) => {
  const [error, setError] = useState<string | null>(null);
  const nameOf = useUserNames();
  const latest = actions[actions.length - 1];
  return (
    <article>
      <strong>
        {typeof metadata.title === "string" ? metadata.title : content}
      </strong>
      {senderIsAgent && <small> · suggested by an agent</small>}
      <p>{typeof metadata.body === "string" ? metadata.body : ""}</p>
      <button
        type="button"
        disabled={latest !== undefined}
        onClick={() =>
          onAction("approve").catch((e: Error) => setError(e.message))
        }
      >
        Approve
      </button>
      {latest && (
        <small>
          {latest.userId === currentUserId
            ? "You"
            : (nameOf(latest.userId) ?? "Someone")}{" "}
          answered: {latest.action}
        </small>
      )}
      {error && <small role="alert">{error}</small>}
    </article>
  );
};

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

function RefundRequestButton({ channelId }: { channelId: string }) {
  const { sendMessage } = useMessages(channelId);
  return (
    <button
      type="button"
      onClick={() =>
        sendMessage({
          type: "custom",
          customType: "refund_request",
          content: "New refund request", // shown where no renderer is registered
          metadata: {
            title: "Refund request",
            body: "Order 1042: confirm the $24.00 refund.",
          },
        })
      }
    >
      Send refund request
    </button>
  );
}
// #endregion

// #region agent-renderers
const Reasoning: AgentRenderer = ({ metadata, streaming }) =>
  metadata.reasoning ? (
    <aside style={{ opacity: streaming ? 0.7 : 1 }}>{metadata.reasoning}</aside>
  ) : null;

const Activity: AgentRenderer = ({ metadata }) => (
  <ol>
    {metadata.activity?.map((item) => (
      <li key={item.id}>
        {item.status}: {item.label}
      </li>
    ))}
  </ol>
);

const withAgentRenderers = {
  refund_request: RefundRequestCard, // an ordinary custom card
  [AGENT_REASONING_KEY]: Reasoning, // "agent.reasoning"
  [AGENT_ACTIVITY_KEY]: Activity, // "agent.activity"
};
// #endregion

export { ChatRoot, RefundRequestButton, withAgentRenderers };
