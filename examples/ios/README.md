# Native iOS sample

1. From the repo root, run `pnpm seed`.
2. Run `node scripts/native/prepare-samples.mjs`.
3. Open `KithwireSample.xcodeproj`.
4. Run the app on an iPhone simulator.

The app uses the local Swift package of this repository. You can sign in as Alice or Bob in both seeded channels. Link cards, action cards, and Agent Streams use the same gateway as the web example.

By default, the app opens the conversation in UIKit. To open it in SwiftUI, add the launch argument `-KithwireSwiftUI`. The app then shows `KithwireChannelView` in a SwiftUI hosting controller.

Use the Appearance menu to follow the system or to force light or dark mode. To start in one mode, use the launch argument `-KithwireAppearance light|dark|system`. The sample also applies the mode to the parent navigation controller, so the status bar and safe areas match in UIKit and SwiftUI.

For details, see [the iOS integration guide](../../docs/ios-integration.md). The generated `seed.json` contains local credentials, so `.gitignore` excludes it.
