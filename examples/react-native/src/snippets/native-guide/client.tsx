import {
  type ChatClient,
  clearStoredSends,
  createKithwireClient,
  MMKVCacheAdapter,
  type MMKVLike,
} from "@kithwire/chat-react-native";

declare function getSessionToken(): Promise<string>;
declare function showSignIn(): void;
declare function reloadMyOwnChatState(): void;
declare function reportToCrashlytics(error: unknown): void;
/** `new MMKV()` from react-native-mmkv. */
declare const mmkv: MMKVLike;

// #region options
// `mmkv` is an MMKV instance: `new MMKV()` from react-native-mmkv.
const storage = new MMKVCacheAdapter(mmkv);

const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
  // Unanswered sends survive an app restart and are sent by the next launch.
  storage,
  // Only when one app signs users in to several Applications.
  applicationId: "support",
  timeouts: { connectMs: 10_000, sendMs: 5_000, streamIdleMs: 60_000 },
  // What has no caller to reject, such as a storage call that threw. Without
  // it such an error is rethrown as an uncaught error.
  deps: { reportError: reportToCrashlytics },
});
// #endregion

// #region logout
async function logOut(userId: string) {
  await client.disconnect();
  // Kithwire has no logout call. Without this, a message the user wrote but the
  // gateway never answered is sent the next time they sign in on this device.
  clearStoredSends(storage, {
    gatewayUrl: "https://chat.example.com",
    applicationId: "support", // the same value the client was created with
    userId,
  });
}
// #endregion

// #region identity-reset
function followIdentity(client: ChatClient) {
  return client.onIdentityReset((reason) => {
    // "switched": connect() named another user. "unauthorized": the gateway
    // refused the session for good. "signed_in": connect() after a refusal.
    if (reason === "unauthorized") showSignIn();
    else reloadMyOwnChatState();
  });
}
// #endregion

export { followIdentity, logOut };
