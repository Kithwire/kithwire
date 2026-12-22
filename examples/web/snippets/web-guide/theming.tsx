import {
  type ChatClient,
  type ChatStringSet,
  KithwireChatProvider,
  type WebTheme,
} from "@kithwire/chat-react";
import type { ReactNode } from "react";

declare const client: ChatClient;

// #region theme
const theme: WebTheme = {
  "--color-kithwire-primary": "#FF3B30",
  "--color-kithwire-bubble-outgoing": "#FF3B30",
  "--color-kithwire-bg": "#FAFAFA",
};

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
