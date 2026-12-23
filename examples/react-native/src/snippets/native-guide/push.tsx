import {
  type ChatClient,
  parseKithwirePush,
} from "@kithwire/chat-react-native";
import { Platform } from "react-native";

declare const client: ChatClient;
declare const openChannel: (channelId: string) => void;

// #region push
export async function registerForPush(token: string) {
  await client.registerPushDevice({
    token,
    platform: Platform.OS === "ios" ? "ios" : "android",
  });
}

export function onPush(data: Record<string, unknown>, signedInUserId: string) {
  const push = parseKithwirePush(data);
  if (push?.channelId && push.userId === signedInUserId)
    openChannel(push.channelId);
}
// #endregion
