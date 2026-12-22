import {
  createKithwireClient,
  MemoryCacheAdapter,
  WebSocketTransport,
} from "@kithwire/chat-core";

declare function getSessionToken(): Promise<string>;

// #region core-client
const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
  // Any Transport: the shared WebSocketTransport, or your own.
  transport: new WebSocketTransport(),
  storage: new MemoryCacheAdapter(),
  // What has no caller to reject (a storage call that threw) lands here.
  deps: { reportError: (error) => console.error("Kithwire", error) },
});
// #endregion

export { client };
