// Generates every Kithwire UI surface's Standard theme from docs/design/theme-source.json:
// web SDK, React Native SDK, UIKit/SwiftUI, Android Views/Compose, and Kithwire Console.
//   node scripts/design/generate-theme.mjs           write the outputs
//   node scripts/design/generate-theme.mjs --check   fail if any output is stale
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const root = new URL("../../", import.meta.url);
const sourcePath = "docs/design/theme-source.json";
const source = JSON.parse(readFileSync(new URL(sourcePath, root), "utf8"));
// Swift color(0x…) literals and the contrast check assume opaque #RRGGBB.
const HEX = /^#[0-9A-Fa-f]{6}$/;
const APPEARANCES = ["light", "dark"];
// Palette role → source token name.
const roles = {
  consoleCanvas: "console-canvas",
  consoleSecondary: "console-secondary",
  consolePrimary: "console-primary",
  canvas: "canvas",
  surface: "surface",
  sidebar: "sidebar",
  accent: "accent",
  incoming: "incoming",
  text: "text",
  muted: "muted",
  border: "border",
  controlBorder: "control-border",
  success: "success",
  warning: "warning",
  error: "error",
  destructive: "destructive",
  onDestructive: "on-destructive",
  focus: "focus",
  primary: "primary",
  outgoing: "outgoing",
  onOutgoing: "on-outgoing",
  // Independent host overrides, with the default action using the inverted text pair.
  action: "text",
  onAction: "surface",
  brand: "brand",
  statusInfoBg: "status-info-bg",
  statusInfoBorder: "status-info-border",
  statusInfoFg: "status-info-fg",
  statusSuccessBg: "status-success-bg",
  statusSuccessBorder: "status-success-border",
  statusSuccessFg: "status-success-fg",
  statusWarningBg: "status-warning-bg",
  statusWarningBorder: "status-warning-border",
  statusWarningFg: "status-warning-fg",
  statusDestructiveBg: "status-destructive-bg",
  statusDestructiveBorder: "status-destructive-border",
  statusDestructiveFg: "status-destructive-fg",
};
function color(appearance, name) {
  const value = source.color[appearance]?.[name]?.$value;
  if (typeof value !== "string" || !HEX.test(value))
    throw new Error(
      `${sourcePath}: color.${appearance}.${name} must be a 6-digit #RRGGBB colour, got ${JSON.stringify(value)}`,
    );
  return value.toUpperCase();
}
const palettes = Object.fromEntries(
  APPEARANCES.map((appearance) => [
    appearance,
    Object.fromEntries(
      Object.entries(roles).map(([key, name]) => [
        key,
        color(appearance, name),
      ]),
    ),
  ]),
);
const header = `Generated from ${sourcePath}; run pnpm design:generate.`;
function output(path, text) {
  const url = new URL(path, root);
  if (path.endsWith(".ts") || path.endsWith(".css")) {
    const formatted = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL("node_modules/@biomejs/biome/bin/biome", root)),
        "format",
        "--stdin-file-path",
        path,
      ],
      { input: text, encoding: "utf8" },
    );
    if (formatted.status !== 0) throw new Error(formatted.stderr);
    text = formatted.stdout;
  }
  if (process.argv.includes("--check")) {
    if (readFileSync(url, "utf8") !== text)
      throw new Error(`Generated drift: ${fileURLToPath(url)}`);
  } else writeFileSync(url, text);
}
output(
  "docs/design/theme-palettes.json",
  JSON.stringify({ source: sourcePath, roles, palettes }, null, 2) + "\n",
);

function px(token, label) {
  const value = token?.$value?.value;
  const unit = token?.$value?.unit;
  if (typeof value !== "number" || !Number.isFinite(value) || unit !== "px")
    throw new Error(
      `${sourcePath}: ${label} must be a finite px dimension, got ${JSON.stringify(token?.$value)}`,
    );
  return value;
}
function dimension(token, label) {
  return `${px(token, label)}px`;
}

// Preserve the design dimensions at the standard size and scale the line
// box with the actual font when the host or the reader enlarges text.
function lineHeight(role) {
  const size = px(source.typography.scale[role], `typography.scale.${role}`);
  if (size <= 0) throw new Error(`Expected a positive font size for ${role}`);
  return (
    px(
      source.typography["line-height"][role],
      `typography.line-height.${role}`,
    ) / size
  );
}

const spacingValues = {
  xs: px(source.spacing.xs, "spacing.xs"),
  sm: px(source.spacing.sm, "spacing.sm"),
  md: px(source.spacing.md, "spacing.md"),
  card: px(source.spacing.card, "spacing.card"),
  lg: px(source.spacing.lg, "spacing.lg"),
  xl: px(source.spacing.xl, "spacing.xl"),
  groupIn: px(source.spacing["group-in"], "spacing.group-in"),
  groupBetween: px(source.spacing["group-between"], "spacing.group-between"),
};

const radiusValues = {
  sm: px(source.radius.sm, "radius.sm"),
  md: px(source.radius.md, "radius.md"),
  control: px(source.radius.control, "radius.control"),
  card: px(source.radius.card, "radius.card"),
  bubble: px(source.radius.bubble, "radius.bubble"),
  pill: px(source.radius.pill, "radius.pill"),
};

const fontScaleValues = {
  small: px(source.typography.scale.small, "typography.scale.small"),
  medium: px(source.typography.scale.medium, "typography.scale.medium"),
  large: px(source.typography.scale.body, "typography.scale.body"),
  title: px(source.typography.scale.title, "typography.scale.title"),
};

// Web SDK: --color-kithwire-* custom properties.
const webNames = {
  canvas: "bg",
  surface: "surface",
  incoming: "bubble-incoming",
  text: "text",
  muted: "text-muted",
  border: "border",
  controlBorder: "control-border",
  success: "success",
  warning: "warning",
  error: "error",
  focus: "focus",
  primary: "primary",
  outgoing: "bubble-outgoing",
  onOutgoing: "bubble-outgoing-text",
  action: "action",
  onAction: "action-text",
  brand: "brand",
};
const web = Object.fromEntries(
  Object.entries(palettes).map(([a, p]) => [
    a,
    Object.fromEntries(
      Object.entries(webNames).map(([k, cssName]) => [
        `--color-kithwire-${cssName}`,
        p[k],
      ]),
    ),
  ]),
);
output(
  "packages/react/src/theme/standard.ts",
  `// ${header}\nimport type { WebTheme } from "./types";\nexport type ThemeAppearance = "light" | "dark";\nexport const StandardThemes: Record<ThemeAppearance, WebTheme> = ${JSON.stringify(web, null, 2)};\n/** The Standard theme for an appearance, with optional token overrides on top. */\nexport function createStandardTheme({ appearance = "light", overrides = {} }: { appearance?: ThemeAppearance; overrides?: WebTheme } = {}): WebTheme {\n  return { ...StandardThemes[appearance], ...overrides };\n}\n`,
);
const declarations = (p) =>
  Object.entries(p)
    .map(([k, v]) => `  ${k}: ${v};`)
    .join("\n");
let css = `/* ${header} */\n@import "./components.css";\n\n`;
// Shared web geometry, typography and z-index roles; chat keeps the platform UI face used by native.
css += `:root {\n${declarations({
  "--font-kithwire-ui": source.typography.family.ui.$value,
  "--font-kithwire-mono": source.typography.family.mono.$value,
  "--font-size-kithwire-small": dimension(
    source.typography.scale.small,
    "typography.scale.small",
  ),
  "--font-size-kithwire-medium": dimension(
    source.typography.scale.medium,
    "typography.scale.medium",
  ),
  "--font-size-kithwire-body": dimension(
    source.typography.scale.body,
    "typography.scale.body",
  ),
  "--font-size-kithwire-title": dimension(
    source.typography.scale.title,
    "typography.scale.title",
  ),
  "--line-height-kithwire-small": lineHeight("small"),
  "--line-height-kithwire-medium": lineHeight("medium"),
  "--line-height-kithwire-body": lineHeight("body"),
  "--line-height-kithwire-title": lineHeight("title"),
  "--font-weight-kithwire-regular": source.typography.weight.regular.$value,
  "--font-weight-kithwire-medium": source.typography.weight.medium.$value,
  "--font-weight-kithwire-semibold": source.typography.weight.semibold.$value,
  "--space-kithwire-xs": dimension(source.spacing.xs, "spacing.xs"),
  "--space-kithwire-sm": dimension(source.spacing.sm, "spacing.sm"),
  "--space-kithwire-md": dimension(source.spacing.md, "spacing.md"),
  "--space-kithwire-card": dimension(source.spacing.card, "spacing.card"),
  "--space-kithwire-lg": dimension(source.spacing.lg, "spacing.lg"),
  "--space-kithwire-xl": dimension(source.spacing.xl, "spacing.xl"),
  "--space-kithwire-group-in": dimension(
    source.spacing["group-in"],
    "spacing.group-in",
  ),
  "--space-kithwire-group-between": dimension(
    source.spacing["group-between"],
    "spacing.group-between",
  ),
  "--radius-kithwire-sm": dimension(source.radius.sm, "radius.sm"),
  "--radius-kithwire-md": dimension(source.radius.md, "radius.md"),
  "--radius-kithwire-control": dimension(
    source.radius.control,
    "radius.control",
  ),
  "--radius-kithwire-card": dimension(source.radius.card, "radius.card"),
  "--radius-kithwire-bubble": dimension(source.radius.bubble, "radius.bubble"),
  "--radius-kithwire-pill": dimension(source.radius.pill, "radius.pill"),
  "--z-kithwire-sticky": source["z-index"].sticky.$value,
  "--z-kithwire-dropdown": source["z-index"].dropdown.$value,
  "--z-kithwire-popover": source["z-index"].popover.$value,
  "--z-kithwire-modal": source["z-index"].modal.$value,
  "--z-kithwire-toast": source["z-index"].toast.$value,
})}\n}\n`;
// Light on :root and on stamped containers; "system" follows the OS only when stamped.
css += `:root, [data-kithwire-appearance="light"], [data-kithwire-appearance="system"] {\n${declarations(web.light)}\n}\n`;
css += `@media (prefers-color-scheme: dark) {\n[data-kithwire-appearance="system"] {\n${declarations(web.dark)}\n}\n}\n`;
css += `[data-kithwire-appearance="dark"] {\n${declarations(web.dark)}\n}\n`;
output("packages/react/src/styles/theme.css", css);

// Kithwire Console: unified surface, accent, status and geometry tokens derived from theme-source.json.
const consoleVars = (p) => ({
  "--background": p.consoleCanvas,
  "--foreground": p.text,
  "--card": p.surface,
  "--card-foreground": p.text,
  "--popover": p.surface,
  "--popover-foreground": p.text,
  "--primary": p.consolePrimary,
  "--primary-foreground": p.onOutgoing,
  "--secondary": p.consoleSecondary,
  "--secondary-foreground": p.text,
  "--muted": p.consoleSecondary,
  "--muted-foreground": p.muted,
  "--accent": p.accent,
  "--accent-foreground": p.text,
  "--destructive": p.destructive,
  "--destructive-foreground": p.onDestructive,
  "--error": p.error,
  "--border": p.border,
  "--input": p.controlBorder,
  "--ring": p.focus,
  "--sidebar": p.sidebar,
  "--status-info-bg": p.statusInfoBg,
  "--status-info-border": p.statusInfoBorder,
  "--status-info-fg": p.statusInfoFg,
  "--status-success-bg": p.statusSuccessBg,
  "--status-success-border": p.statusSuccessBorder,
  "--status-success-fg": p.statusSuccessFg,
  "--status-warning-bg": p.statusWarningBg,
  "--status-warning-border": p.statusWarningBorder,
  "--status-warning-fg": p.statusWarningFg,
  "--status-destructive-bg": p.statusDestructiveBg,
  "--status-destructive-border": p.statusDestructiveBorder,
  "--status-destructive-fg": p.statusDestructiveFg,
});
const consoleCss = `/* ${header} */\n:root {\n${declarations({
  ...consoleVars(palettes.light),
  "--radius": dimension(source.radius.console, "radius.console"),
  "--kithwire-font-sans": source.typography.family.ui.$value,
  "--kithwire-font-mono": source.typography.family.mono.$value,
})}\n}\n\n.dark {\n${declarations(consoleVars(palettes.dark))}\n}\n`;
output("packages/console/src/app/tokens.css", consoleCss);

// React Native, UIKit and Android share one palette shape.
const nativeNames = {
  primary: "primary",
  canvas: "background",
  surface: "surface",
  text: "text",
  muted: "textMuted",
  border: "border",
  controlBorder: "controlBorder",
  incoming: "bubbleIncoming",
  outgoing: "bubbleOutgoing",
  onOutgoing: "bubbleOutgoingText",
  action: "action",
  onAction: "actionText",
  error: "error",
  success: "success",
  warning: "warning",
  focus: "focus",
};
const native = Object.fromEntries(
  Object.entries(palettes).map(([a, p]) => [
    a,
    Object.fromEntries(
      Object.entries(nativeNames).map(([key, name]) => [name, p[key]]),
    ),
  ]),
);
const rn = Object.fromEntries(
  Object.entries(native).map(([a, palette]) => [
    a,
    {
      palette: { ...palette, brand: palettes[a].brand },
      typography: {
        fontFamily: "System",
        fontSize: fontScaleValues,
      },
      spacing: spacingValues,
      radius: radiusValues,
    },
  ]),
);
output(
  "packages/react-native/src/theme/standard.ts",
  `// ${header}\nimport type { ChatTheme, DeepPartial } from "./types";\nexport type ThemeAppearance = "light" | "dark";\nexport const StandardThemes: Record<ThemeAppearance, ChatTheme> = ${JSON.stringify(rn, null, 2)};\n/** The Standard theme for an appearance, with optional palette, typography, spacing and radius overrides deep-merged on top. */\nexport function createStandardTheme({ appearance = "light", overrides = {} }: { appearance?: ThemeAppearance; overrides?: DeepPartial<ChatTheme> } = {}): ChatTheme {\n const base = StandardThemes[appearance];\n return {...base, palette: {...base.palette, ...overrides.palette}, typography: {...base.typography, ...overrides.typography, fontSize: {...base.typography.fontSize, ...overrides.typography?.fontSize}}, spacing: base.spacing ? {...base.spacing, ...overrides.spacing} : undefined, radius: base.radius ? {...base.radius, ...overrides.radius} : undefined};\n}\n`,
);
const swiftPalette = (palette) =>
  Object.entries(palette)
    .map(
      ([k, v], i, all) =>
        `            ${k}: color(0x${v.slice(1)})${i === all.length - 1 ? ")," : ","}`,
    )
    .join("\n");
const swiftDynamicPalette = (lightPalette, darkPalette) =>
  Object.entries(lightPalette)
    .map(
      ([k, v], i, all) =>
        `            ${k}: dynamic(0x${v.slice(1)}, 0x${darkPalette[k].slice(1)})${i === all.length - 1 ? ")," : ","}`,
    )
    .join("\n");
const swiftGeometry = `          spacing: .standard,
          radius: .standard,`;
let swift = `// ${header}
#if canImport(UIKit)
  import UIKit

  public enum KithwireAppearance { case light, dark, system }

  extension KithwireTheme.Spacing {
    /// Standard spacing values from docs/design/theme-source.json.
    public static let standard = KithwireTheme.Spacing(
      xs: ${spacingValues.xs}, sm: ${spacingValues.sm}, md: ${spacingValues.md}, card: ${spacingValues.card}, lg: ${spacingValues.lg}, xl: ${spacingValues.xl},
      groupIn: ${spacingValues.groupIn}, groupBetween: ${spacingValues.groupBetween})
  }

  extension KithwireTheme.Radius {
    /// Standard radius values from docs/design/theme-source.json.
    public static let standard = KithwireTheme.Radius(
      sm: ${radiusValues.sm}, md: ${radiusValues.md}, control: ${radiusValues.control}, card: ${radiusValues.card}, bubble: ${radiusValues.bubble},
      pill: ${radiusValues.pill})
  }

  extension KithwireTheme {
    /// The Standard theme for an appearance.
    public static func standard(appearance: KithwireAppearance = .light) -> KithwireTheme {
      func color(_ hex: UInt32) -> UIColor {
        UIColor(
          red: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255,
          blue: CGFloat(hex & 255) / 255, alpha: 1)
      }
      func dynamic(_ light: UInt32, _ dark: UInt32) -> UIColor {
        UIColor { traits in traits.userInterfaceStyle == .dark ? color(dark) : color(light) }
      }
      switch appearance {
`;
for (const [a, palette] of Object.entries(native)) {
  swift += `      case .${a}:
        return KithwireTheme(
          palette: .init(
${swiftPalette(palette)}
${swiftGeometry}
          appearance: .${a})
`;
}
swift += `      case .system:
        return KithwireTheme(
          palette: .init(
${swiftDynamicPalette(native.light, native.dark)}
${swiftGeometry}
          appearance: .system)
      }
    }
  }
#endif
`;
// The emitted Swift mirrors the style of the hand-written KithwireChatUI sources and
// is not machine-formatted here (swift-format is unavailable off macOS). Native CI
// only lints it (`scripts/native/check-format.sh swift`), so template changes must
// keep that style by hand.
output("packages/ios/Sources/KithwireChatUI/StandardTheme.swift", swift);

// Android: explicit Light/Dark themes, and a DayNight theme that follows the system.
const androidItems = (a, palette) =>
  Object.entries({
    "android:statusBarColor": palette.surface,
    "android:windowLightStatusBar": a === "light",
    "android:navigationBarColor": palette.surface,
    "android:windowLightNavigationBar": a === "light",
    "android:colorAccent": palette.primary,
    ...Object.fromEntries(
      Object.entries(palette).map(([k, v]) => [`kithwire_${k}`, v]),
    ),
  })
    .map(([key, val]) => `    <item name="${key}">${val}</item>\n`)
    .join("");
// tools:targetApi documents that windowLightNavigationBar (API 27) is ignored below it.
let xml = `<!-- ${header} -->\n<resources xmlns:tools="http://schemas.android.com/tools">\n`;
for (const [a, palette] of Object.entries(native)) {
  const name = `Theme.Kithwire.${a === "light" ? "Light" : "Dark"}`;
  xml += `  <style name="${name}" parent="Theme.AppCompat.${a === "light" ? "Light." : ""}NoActionBar" tools:targetApi="27">\n${androidItems(a, palette)}  </style>\n`;
}
xml += `  <!-- Follows the system: values-night/styles.xml points it at Theme.Kithwire.Dark. -->\n  <style name="Theme.Kithwire.DayNight" parent="Theme.Kithwire.Light" />\n</resources>\n`;
output("packages/android/chat-ui/src/main/res/values/styles.xml", xml);
output(
  "packages/android/chat-ui/src/main/res/values-night/styles.xml",
  `<!-- ${header} -->\n<resources>\n  <style name="Theme.Kithwire.DayNight" parent="Theme.Kithwire.Dark" />\n</resources>\n`,
);
const attrs = `<!-- ${header} -->\n<resources>\n${Object.values(nativeNames)
  .map((name) => `<attr name="kithwire_${name}" format="color"/>`)
  .join("\n")}\n</resources>\n`;
output("packages/android/chat-ui/src/main/res/values/attrs.xml", attrs);
const dimens = `<!-- ${header} -->
<resources>
  <dimen name="kithwire_space_xs">${spacingValues.xs}dp</dimen>
  <dimen name="kithwire_space_sm">${spacingValues.sm}dp</dimen>
  <dimen name="kithwire_space_md">${spacingValues.md}dp</dimen>
  <dimen name="kithwire_space_card">${spacingValues.card}dp</dimen>
  <dimen name="kithwire_space_lg">${spacingValues.lg}dp</dimen>
  <dimen name="kithwire_space_xl">${spacingValues.xl}dp</dimen>
  <dimen name="kithwire_space_group_in">${spacingValues.groupIn}dp</dimen>
  <dimen name="kithwire_space_group_between">${spacingValues.groupBetween}dp</dimen>
  <dimen name="kithwire_radius_sm">${radiusValues.sm}dp</dimen>
  <dimen name="kithwire_radius_md">${radiusValues.md}dp</dimen>
  <dimen name="kithwire_radius_control">${radiusValues.control}dp</dimen>
  <dimen name="kithwire_radius_card">${radiusValues.card}dp</dimen>
  <dimen name="kithwire_radius_bubble">${radiusValues.bubble}dp</dimen>
  <dimen name="kithwire_radius_pill">${radiusValues.pill}dp</dimen>
</resources>
`;
output("packages/android/chat-ui/src/main/res/values/dimens.xml", dimens);
console.log(
  process.argv.includes("--check")
    ? "Standard theme outputs match docs/design/theme-source.json"
    : "Generated Standard theme outputs",
);
