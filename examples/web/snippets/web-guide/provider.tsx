import {
  builtinCardRenderers,
  type ChatClient,
  KithwireChatProvider,
  useUserNames,
} from "@kithwire/chat-react";
import type { ReactNode } from "react";

declare const client: ChatClient;
declare const directory: Map<string, { name: string }>;

// #region provider
// Defined outside the component: a new function identity re-renders every name.
const resolveUserName = (userId: string) => directory.get(userId)?.name;

function ChatRoot(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider
      client={client}
      userId={props.userId}
      resolveUserName={resolveUserName}
      cardRenderers={builtinCardRenderers}
      appearance="system"
      strings={{ MESSAGE_INPUT_PLACEHOLDER: "Write a reply" }}
    >
      {props.children}
    </KithwireChatProvider>
  );
}
// #endregion

// #region use-user-names
function SenderName({ userId }: { userId: string }) {
  const nameOf = useUserNames();
  // undefined when nobody knows a name: show your own stand-in, not the id.
  return <span>{nameOf(userId) ?? "Someone"}</span>;
}
// #endregion

export { ChatRoot, SenderName };
