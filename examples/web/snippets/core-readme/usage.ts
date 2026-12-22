import {
  createChannelMessages,
  createKithwireClient,
  systemClock,
  WebSocketTransport,
} from "@kithwire/chat-core";

declare function getSessionToken(): Promise<string>;

export async function firstMessage(userId: string, channelId: string) {
  // #region usage
  const client = createKithwireClient({
    url: "https://chat.example.com", // the gateway root, with no path suffix
    getToken: getSessionToken, // a Kithwire session token from your backend
    transport: new WebSocketTransport(),
  });
  await client.connect(userId);

  // One channel's list: history, live messages, pending sends, Streams.
  const channel = createChannelMessages(client, channelId, systemClock);
  const stop = channel.subscribe(() => {
    const { messages, status } = channel.getSnapshot();
    console.log(status, messages.length);
  });

  const stored = await channel.send({ content: "Hello" }).promise;
  console.log(stored.id);
  stop();
  // #endregion
}
