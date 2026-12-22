import { ConnectedScreen } from "./connected-screen";

export default async function ConnectedPage({
  params,
}: {
  params: Promise<{ channelId: string }>;
}) {
  const { channelId } = await params;
  return <ConnectedScreen key={channelId} channelId={channelId} />;
}
