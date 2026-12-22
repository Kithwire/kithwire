// #region web
import {
  createKithwireClient,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react";
import "@kithwire/chat-react/styles.css";

declare function getSessionToken(): Promise<string>; // your backend's route

const client = createKithwireClient({
  url: "https://chat.example.com", // the gateway's origin
  getToken: getSessionToken,
});

export function App(props: { userId: string; channelId: string }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId}>
      <div style={{ height: 600 }}>
        <KithwireChannel channelId={props.channelId} />
      </div>
    </KithwireChatProvider>
  );
}
// #endregion
