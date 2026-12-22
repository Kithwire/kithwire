import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react-native";

// Your backend authenticates the person and returns a Kithwire session token it
// requested from the Admin API. This route is yours, not Kithwire's.
async function getSessionToken(): Promise<string> {
  const response = await fetch("https://api.example.com/chat-session", {
    method: "POST",
  });
  return (await response.json()).token;
}

// Create the client once, outside your components.
const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway root, with no path suffix
  getToken: getSessionToken,
});

export function ChatScreen(props: {
  userId: string;
  channelId: string;
  onBack: () => void;
}) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      {/* KithwireChannel fills its parent (flex: 1). */}
      <KithwireChannel channelId={props.channelId} onBack={props.onBack} />
    </KithwireChatProvider>
  );
}
