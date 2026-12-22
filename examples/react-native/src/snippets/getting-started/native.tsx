import {
  createKithwireClient,
  MMKVCacheAdapter,
  type MMKVLike,
  KithwireChannel,
  KithwireChatProvider,
} from "@kithwire/chat-react-native";

declare function getSessionToken(): Promise<string>;
declare const mmkv: MMKVLike;

// #region client
// getSessionToken is your backend's route; mmkv is `new MMKV()` from
// react-native-mmkv.

const client = createKithwireClient({
  url: "http://localhost:3100", // the gateway's origin
  getToken: getSessionToken,
  storage: new MMKVCacheAdapter(mmkv), // unsent messages survive restarts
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
