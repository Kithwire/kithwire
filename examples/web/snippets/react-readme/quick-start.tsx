import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

// Your backend authenticates the person and returns a Kithwire session token it
// requested from the Admin API. This route is yours, not Kithwire's.
async function getSessionToken(): Promise<string> {
  const response = await fetch("/api/chat-session", { method: "POST" });
  return (await response.json()).token;
}

// Create the client once, outside your components.
const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway root, with no path suffix
  getToken: getSessionToken,
});

export function Chat(props: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      {/* KithwireChannel fills its container: give that a height. */}
      <div style={{ height: 600 }}>
        <KithwireChannel channelId={props.channelId} />
      </div>
    </KithwireChatProvider>
  );
}
