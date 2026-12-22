# Native Android sample

The Android app is the `:sample` module in [`packages/android`](../../packages/android). The SDK and the sample thus share one Gradle build. This app is separate from the React Native example.

[The Android integration guide](../../docs/android-integration.md#run-and-test-locally) explains each step:

1. Run `pnpm seed`.
2. Run `node scripts/native/prepare-samples.mjs`.
3. Start an Android emulator.
4. Forward ports 3100 and 9000.
5. Install the app with `:sample:installDebug`.

You can sign in as Alice or Bob in both demo channels. Link cards, action cards, and Agent Streams use the same gateway and seed as the web example.
