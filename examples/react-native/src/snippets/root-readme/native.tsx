// #region native
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react-native";

declare function getSessionToken(): Promise<string>; // your backend's route

const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway's origin
  getToken: getSessionToken,
});

export function ChatScreen(props: {
  userId: string;
  channelId: string;
  onBack: () => void;
}) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      <KithwireChannel channelId={props.channelId} onBack={props.onBack} />
    </KithwireChatProvider>
  );
}
// #endregion
