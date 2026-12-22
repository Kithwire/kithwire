import type { ClipboardServiceInterface } from "./types";
import { unavailable } from "./native-module";

interface Clipboard {
  setString(text: string): void;
  getString(): Promise<string>;
}

function loadClipboard(): Clipboard {
  try {
    return require("@react-native-clipboard/clipboard").default;
  } catch {
    return unavailable("@react-native-clipboard/clipboard");
  }
}

export function createNativeClipboardService(): ClipboardServiceInterface {
  return {
    setString(text) {
      loadClipboard().setString(text);
    },
    async getString() {
      return loadClipboard().getString();
    },
  };
}
