import { ActionCard } from "./ActionCard";
import { LinkPreviewCard } from "./LinkPreviewCard";
/** Opt in through cardRenderers; custom types are never implicitly reserved. */
export const builtinCardRenderers = {
  action_card: ActionCard,
  action: ActionCard,
  "agent.input": ActionCard,
  link_preview: LinkPreviewCard,
  link: LinkPreviewCard,
};
