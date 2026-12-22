import { useLocalization } from "../../localization/provider";
import type { Message } from "@kithwire/chat-core";

export function UnknownMessage({ message }: { message: Message }) {
  const strings = useLocalization();
  return (
    <div data-testid="unknown-message" className="kithwire-unknown-message">
      {message.content || strings.UNKNOWN_MESSAGE}
    </div>
  );
}
