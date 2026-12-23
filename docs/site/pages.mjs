export const groups = {
  "Get started": [
    ["index", "Overview"],
    ["quickstart", "Quickstart", "docs/site/quickstart.md"],
    ["integration", "Integration walkthrough", "docs/getting-started.md"],
  ],
  "Client SDKs": [
    ["react", "React", "docs/react-web-integration.md", "Web apps & Next.js"],
    ["react-reference", "React API reference", "docs/react-web-reference.md"],
    [
      "react-native",
      "React Native",
      "docs/react-native-integration.md",
      "Shared iOS & Android UI",
    ],
    [
      "react-native-reference",
      "React Native API reference",
      "docs/react-native-reference.md",
    ],
    ["ios", "iOS (Swift)", "docs/ios-integration.md", "Native UIKit & SwiftUI"],
    [
      "android",
      "Android (Kotlin)",
      "docs/android-integration.md",
      "Native Views & Compose",
    ],
    ["themes", "Theming & tokens", "docs/design/standard-theme.md"],
  ],
  "Backend & Agents": [
    ["server", "Server SDK", "docs/server-sdk.md"],
    ["webhooks", "Webhooks", "docs/webhooks.md"],
    ["push", "Push notifications", "docs/push-notifications.md"],
    ["agents", "AI Agents & Streams", "docs/eve-integration.md"],
  ],
  Operate: [
    ["console", "Admin Console", "docs/console.md"],
    ["operations", "Self-hosting", "docs/operations.md"],
    ["storage", "Object storage", "docs/rustfs-builds.md"],
  ],
  Reference: [
    ["api", "HTTP API"],
    ["protocol", "Wire protocol", "docs/protocol.md"],
    ["glossary", "Glossary", "CONTEXT.md"],
  ],
};

export const pages = Object.entries(groups).flatMap(([group, items]) =>
  items.map(([slug, title, file, detail]) => ({
    group,
    slug,
    title,
    file,
    detail,
    href: slug + ".html",
  })),
);
