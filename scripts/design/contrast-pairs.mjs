// What the SDK components draw, for check-contrast.mjs. Text needs 4.5:1 (body
// size and smaller); focus indicators, control boundaries and filled controls
// need 3:1 against what surrounds them (WCAG 2.2 1.4.3 and 1.4.11).
const TEXT = 4.5;
const UI = 3;

const pair = (fg, bg, min, use, extra = {}) => ({
  id: `${fg}/${bg}${extra.idSuffix ?? ""}`,
  fg,
  bg,
  min,
  use,
  ...extra,
});

export const PAIRS = [
  pair("text", "canvas", TEXT, "Body text, system messages, composer text"),
  pair(
    "text",
    "surface",
    TEXT,
    "Card, header, dialog and menu text, attachment icon and inverted agent initials",
  ),
  pair(
    "text",
    "incoming",
    TEXT,
    "Other people's bubbles and secondary actions",
  ),
  pair(
    "muted",
    "canvas",
    TEXT,
    "Timestamps, receipts, date separators, composer placeholder",
  ),
  pair(
    "muted",
    "surface",
    TEXT,
    "Card captions, connection banner while connecting",
  ),
  pair(
    "muted",
    "incoming",
    TEXT,
    "Agent badge, disabled send icon, pending and inactive card actions",
  ),
  pair(
    "onOutgoing",
    "outgoing",
    TEXT,
    "Own bubbles and their underlined links, send icon; selected text in other people's bubbles",
  ),
  pair(
    "primary",
    "canvas",
    TEXT,
    "Links and interactive text on the conversation",
  ),
  pair("primary", "surface", TEXT, "Unread and jump buttons, file viewer link"),
  pair(
    "primary",
    "incoming",
    TEXT,
    "Underlined links in other people's bubbles, avatar initials",
  ),
  pair("success", "canvas", TEXT, "Completed activity"),
  pair("success", "surface", TEXT, "Card answered status"),
  pair("success", "incoming", TEXT, "Completed activity inside filled fields"),
  pair("warning", "canvas", TEXT, "Attention text"),
  pair(
    "warning",
    "surface",
    TEXT,
    "Connection banner while reconnecting or offline",
  ),
  pair("warning", "incoming", TEXT, "Attention text inside filled fields"),
  pair("error", "canvas", TEXT, "Failed message status"),
  pair("error", "surface", TEXT, "Card error, connection error"),
  pair("error", "incoming", TEXT, "Attachment error"),
  pair("focus", "canvas", UI, "Focus ring (offset outside the control)"),
  pair("focus", "surface", UI, "Focus ring on cards, header and composer"),
  pair("focus", "incoming", UI, "Focus ring next to filled controls"),
  pair(
    "controlBorder",
    "canvas",
    UI,
    "Control boundary: scroll-to-bottom, unread count, attachment rows, link previews",
  ),
  pair(
    "controlBorder",
    "surface",
    UI,
    "Control boundary: composer field and pending card actions",
  ),
  pair(
    "controlBorder",
    "incoming",
    UI,
    "Control boundary against a filled control's own fill",
  ),
  pair("outgoing", "canvas", TEXT, "Own bubble on the conversation"),
  pair("outgoing", "surface", TEXT, "Send control fill"),
  pair("onAction", "action", TEXT, "Primary card action label"),
  pair("action", "surface", UI, "Primary card action fill"),
  pair("brand", "canvas", UI, "Brand graphic"),
  pair("brand", "surface", UI, "Brand graphic on cards"),
  // React Native card actions dim while pressed: the whole button at 0.85 over the card.
  pair(
    "onAction",
    "action",
    TEXT,
    "Primary card action while pressed (React Native, 0.85 over the card)",
    {
      idSuffix: "@pressed",
      group: { alpha: 0.85, over: "surface" },
    },
  ),
  pair(
    "text",
    "incoming",
    TEXT,
    "Secondary card action while pressed (React Native, 0.85 over the card)",
    {
      idSuffix: "@pressed",
      group: { alpha: 0.85, over: "surface" },
    },
  ),
  pair(
    "action",
    "surface",
    UI,
    "Primary card action boundary while pressed (React Native, 0.85 over the card)",
    {
      idSuffix: "@pressed",
      group: { alpha: 0.85, over: "surface" },
    },
  ),
  // Kithwire Console surface, destructive and semantic status pairs.
  pair("text", "consoleCanvas", TEXT, "Console page text"),
  pair("muted", "consoleCanvas", TEXT, "Console captions"),
  pair("muted", "consoleSecondary", TEXT, "Console secondary text"),
  pair("text", "consoleSecondary", TEXT, "Console secondary button labels"),
  pair(
    "consolePrimary",
    "consoleCanvas",
    TEXT,
    "Console links and code keywords",
  ),
  pair("consolePrimary", "surface", TEXT, "Console links on cards"),
  pair("onOutgoing", "consolePrimary", TEXT, "Console primary button labels"),
  pair("focus", "consoleCanvas", UI, "Console page focus ring"),
  pair("controlBorder", "consoleCanvas", UI, "Console form control boundaries"),
  pair("text", "sidebar", TEXT, "Console sidebar primary text"),
  pair("muted", "sidebar", TEXT, "Console sidebar secondary and nav text"),
  pair(
    "consolePrimary",
    "sidebar",
    TEXT,
    "Console sidebar links and icons (--primary)",
  ),
  pair(
    "consolePrimary",
    "accent",
    TEXT,
    "Console sidebar active icon (--primary on accent)",
  ),
  pair("text", "accent", TEXT, "Console hovered and active nav/menu items"),
  pair("muted", "accent", TEXT, "Console muted text on active surfaces"),
  pair("onDestructive", "destructive", TEXT, "Console destructive button text"),
  pair(
    "destructive",
    "surface",
    TEXT,
    "Console destructive inline error text on cards",
  ),
  pair(
    "destructive",
    "consoleSecondary",
    TEXT,
    "Console destructive inline error text on muted/hovered rows",
  ),
  pair(
    "destructive",
    "surface",
    UI,
    "Console destructive button boundary on cards",
    { idSuffix: "@ui" },
  ),
  pair(
    "statusSuccessFg",
    "consoleCanvas",
    TEXT,
    "Console code example strings",
  ),
  pair("focus", "sidebar", UI, "Console keyboard focus ring on sidebar"),
  pair(
    "statusInfoFg",
    "statusInfoBg",
    TEXT,
    "Console info alert and badge text",
  ),
  pair(
    "statusSuccessFg",
    "statusSuccessBg",
    TEXT,
    "Console success alert and badge text",
  ),
  pair(
    "statusWarningFg",
    "statusWarningBg",
    TEXT,
    "Console warning alert and badge text",
  ),
  pair(
    "statusDestructiveFg",
    "statusDestructiveBg",
    TEXT,
    "Console destructive alert and badge text",
  ),
];

// Neutral steps that separate regions. Decorative, so no minimum; reported so
// the separation stays visible when the neutrals change.
export const SEPARATIONS = [
  ["surface", "canvas", "Cards and header against the conversation"],
  ["sidebar", "consoleCanvas", "Console sidebar rail against main canvas"],
  ["accent", "sidebar", "Console active nav item against sidebar"],
  ["incoming", "canvas", "Other people's bubbles against the conversation"],
  ["incoming", "surface", "Filled fields against cards and composer"],
  ["border", "canvas", "Dividers and card outlines on the conversation"],
  ["border", "surface", "Dividers and card outlines on cards"],
];

// The directories whose component code the translucency lint reads.
export const SDK_SOURCES = [
  "packages/react/src",
  "packages/react-native/src",
  "packages/ios/Sources",
  "packages/android/chat-ui/src/main",
];

// Every translucent draw in SDK code: a composited pair above, or decorative
// (never text or a control boundary) with the reason.
export const TRANSLUCENCY = [
  {
    file: "packages/react/src/styles/components.css",
    contains: "--shadow-kithwire-edge:",
    reason: "Sample sign-in and navigation accents",
  },
  {
    file: "packages/react/src/styles/components.css",
    contains: "--shadow-kithwire-panel:",
    reason: "Raised panels and controls keep their own checked boundaries",
  },
  {
    file: "packages/react/src/styles/components.css",
    contains: "box-shadow: 0 8px 30px #0002",
    reason: "Context menu shadow; the menu's edge is its border",
  },
  {
    file: "packages/react/src/styles/components.css",
    contains: "background: #0009",
    reason: "Modal scrim; everything in the dialog sits on its opaque surface",
  },
  {
    file: "packages/react/src/styles/components.css",
    contains: "opacity: 0.3",
    reason:
      "Stream caret blink; the streamed text stays opaque, the caret is opaque at rest, and reduced motion stops the blink",
  },
  {
    file: "packages/react-native/src/components/cards/ActionCard.tsx",
    contains: "opacity: 0.85",
    pair: "onAction/action@pressed",
  },
  {
    file: "packages/react-native/src/modules/Input/index.tsx",
    contains: "opacity: 0,",
    reason:
      "Hidden text measures the iOS prompt at the current font scale. The visible placeholder uses the checked textMuted color.",
  },
  {
    file: "packages/android/chat-ui/src/main/kotlin/io/github/kithwire/uikit/MessageListAdapter.kt",
    contains: "override fun setAlpha(alpha: Int)",
    reason:
      "Drawable.setAlpha contract of the avatar drawable; callers pass opaque",
  },
  {
    file: "packages/android/chat-ui/src/main/kotlin/io/github/kithwire/uikit/MessageListAdapter.kt",
    contains: "paint.alpha = alpha",
    reason:
      "Drawable.setAlpha contract of the avatar drawable; callers pass opaque",
  },
];
