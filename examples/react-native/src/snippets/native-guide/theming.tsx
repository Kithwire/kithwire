import type { ReactNode } from "react";
import {
  type ChatClient,
  type ChatStringSet,
  createStandardTheme,
  KithwireChatProvider,
} from "@kithwire/chat-react-native";

declare const client: ChatClient;

// #region theme
// Deep-merged over the chosen appearance: name only what you change.
const theme = createStandardTheme({
  appearance: "light",
  overrides: {
    palette: {
      primary: "#FF3B30",
      bubbleOutgoing: "#FF3B30",
      background: "#FAFAFA",
    },
    typography: {
      fontFamily: "Inter",
      fontSize: { large: 18 },
    },
  },
});

function ThemedChat(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider client={client} userId={props.userId} theme={theme}>
      {props.children}
    </KithwireChatProvider>
  );
}
// #endregion

// #region strings
const spanish: Partial<ChatStringSet> = {
  MESSAGE_INPUT_PLACEHOLDER: "Escribe un mensaje…",
  SEND_BUTTON: "Enviar",
  NO_MESSAGES: "No hay mensajes",
  UNKNOWN_USER: "Alguien",
  // `names` holds the names that are known; `count` is how many are typing.
  TYPING_INDICATOR: (names, count) =>
    count === 1
      ? `${names[0] ?? "Alguien"} está escribiendo…`
      : `${count} personas están escribiendo…`,
};

function SpanishChat(props: { userId: string; children: ReactNode }) {
  return (
    <KithwireChatProvider
      client={client}
      userId={props.userId}
      strings={spanish}
    >
      {props.children}
    </KithwireChatProvider>
  );
}
// #endregion

export { SpanishChat, ThemedChat };
