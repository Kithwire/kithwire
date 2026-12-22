import type { ChatClient } from "@kithwire/chat-react";

/** `agent` is a client connected as the Agent participant. */
export async function streamOneTurn(agent: ChatClient, channelId: string) {
  // #region stream
  const streamId = crypto.randomUUID(); // must be a UUID: the gateway refuses anything else
  agent.streamMessage(
    channelId,
    streamId,
    "reasoning",
    "Looking up the order…",
  );
  agent.streamMessage(
    channelId,
    streamId,
    "activity",
    JSON.stringify([{ id: "a", label: "Search orders", status: "running" }]),
  );
  agent.streamMessage(channelId, streamId, "text", "Your order shipped today.");
  await agent.sendMessage(channelId, {
    content: "Your order shipped today.",
    clientMsgId: streamId, // the same id: the placeholder is confirmed in place
    metadata: {
      activity: [{ id: "a", label: "Search orders", status: "done" }],
    },
  }).promise;

  // A turn that ends without a Message: the placeholder disappears.
  const cancelledId = crypto.randomUUID();
  agent.streamMessage(channelId, cancelledId, "text", "Never mind");
  agent.endStream(channelId, cancelledId, "cancelled");
  // #endregion
}
