import { CardRegistry as GenericCardRegistry } from "@kithwire/chat-core";
import type { CardRenderer } from "./types";

export class CardRegistry extends GenericCardRegistry<CardRenderer> {
  /** `fallback` answers for the types `renderers` does not name. */
  static fromMap(
    renderers: Record<string, CardRenderer>,
    fallback?: CardRegistry | null,
  ): CardRegistry {
    return new CardRegistry(renderers, fallback);
  }
}
