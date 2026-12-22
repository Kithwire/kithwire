import {
  type ChatClient,
  clearStoredSends,
  createKithwireClient,
  LocalStorageCacheAdapter,
} from "@kithwire/chat-react";

declare function getSessionToken(): Promise<string>;
declare function showSignIn(): void;
declare function reloadMyOwnChatState(): void;

// #region options
const storage = new LocalStorageCacheAdapter();

const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
  // Unanswered sends survive a reload and are sent by the next page load.
  storage,
  // Only when one origin signs users in to several Applications.
  applicationId: "support",
  timeouts: { connectMs: 10_000, sendMs: 5_000, streamIdleMs: 60_000 },
});
// #endregion

// #region logout
async function logOut(userId: string) {
  await client.disconnect();
  // Kithwire has no logout call. Without this, a message the user wrote but the
  // gateway never answered is sent the next time they sign in on this browser.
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
