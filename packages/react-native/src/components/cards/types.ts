import type { ReactNode } from "react";
import type { CardRenderer as GenericCardRenderer } from "@kithwire/chat-core";

export type {
  CardActionHandler,
  CardRenderProps,
  LegacyCardActionHandler,
} from "@kithwire/chat-core";

export type CardRenderer = GenericCardRenderer<ReactNode>;
