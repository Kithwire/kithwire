// #region client
// chat-client.ts (browser)
import { createKithwireClient } from "@kithwire/chat-react";

const getSessionToken = async (): Promise<string> => {
  const response = await fetch("/api/chat-session", { method: "POST" });
  if (!response.ok) throw new Error(`No chat session: ${response.status}`);
  const { token } = await response.json();
  return token;
};

export const client = createKithwireClient({
  url: "https://chat.example.com",
  getToken: getSessionToken,
});
// <KithwireChatProvider client={client} userId={user.id}> … </KithwireChatProvider>
// #endregion
