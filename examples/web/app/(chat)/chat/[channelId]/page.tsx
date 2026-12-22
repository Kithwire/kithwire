import { ChatScreen } from "./chat-screen";

export default async function ChatPage({
  params,
}: {
  params: Promise<{ channelId: string }>;
}) {
  const { channelId } = await params;
  // A fresh screen per channel: draft, scroll and read-marking state are per channel.
  return <ChatScreen key={channelId} channelId={channelId} />;
}
