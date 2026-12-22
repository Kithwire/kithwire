// #region cards
import { ActionCard, LinkPreviewCard } from "@kithwire/chat-react";
const cardRenderers = {
  action_card: ActionCard,
  link_preview: LinkPreviewCard,
};
// Pass cardRenderers to KithwireChatProvider (web or React Native).
// #endregion
export { cardRenderers };
