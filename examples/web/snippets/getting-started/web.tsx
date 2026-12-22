// #region client
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

// Your backend authenticates the person and returns a Kithwire session token.
// The client asks once per signed-in user and keeps the token; it asks again
// only when the gateway refuses it.
async function getSessionToken(): Promise<string> {
  const response = await fetch("/api/chat-session", { method: "POST" });
  if (!response.ok) throw new Error(`No chat session: ${response.status}`);
  return (await response.json()).token;
}

// The gateway's origin: no /chat/v1, no /ws.
const client = createKithwireClient({
  url: "http://localhost:3100",
  getToken: getSessionToken,
});

export function Conversation(props: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      <div style={{ height: 600 }}>
        <KithwireChannel channelId={props.channelId} />
      </div>
    </KithwireChatProvider>
  );
}
// #endregion
