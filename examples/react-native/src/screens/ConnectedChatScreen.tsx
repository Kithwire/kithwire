import React from "react";
import { Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  KithwireChannel,
  useKithwireChatContext,
  useTheme,
} from "@kithwire/chat-react-native";
import { composedMessage } from "@kithwire/example-shared";
import type { RootStackParamList } from "../navigation";

type Props = NativeStackScreenProps<RootStackParamList, "ConnectedChat">;

/**
 * The shortest path to a working conversation: `<KithwireChannel>` loads the
 * channel and wires history, live messages, Streams, typing, read receipts,
 * uploads and the connection banner from the provider in `App.tsx`.
 *
 * `ChatScreen` shows the same conversation composed from the hooks.
 */
export function ConnectedChatScreen({ route, navigation }: Props) {
  const { channelId } = route.params;
  const { currentUserId } = useKithwireChatContext();
  const theme = useTheme();
  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: theme.palette.background }}
    >
      <KithwireChannel
        channelId={channelId}
        useSafeArea={false}
        // Android's adjustResize already sizes this activity above the keyboard.
        avoidKeyboard={Platform.OS !== "android"}
        onBack={navigation.goBack}
        // The demo commands (/link, /action) work here too.
        onBeforeSendMessage={(params) => ({
          ...composedMessage(params.content, currentUserId),
          clientMsgId: params.clientMsgId,
        })}
      />
    </SafeAreaView>
  );
}
