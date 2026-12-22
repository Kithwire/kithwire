/**
 * Kithwire Chat — React Native sample app.
 *
 * Mirrors the Next.js sample in examples/web. Two screens behind a
 * native-stack navigator with a picker at the root:
 *
 *   PickerScreen       — sign in as Alice or Bob
 *   ChannelListScreen    — seeded list of demo channels
 *   ChatScreen           — composes the SDK hooks directly
 *   ConnectedChatScreen  — the same conversation as one <KithwireChannel>
 *
 */
import React, { useMemo, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  useColorScheme,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { NavigationContainer } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import {
  KithwireChatProvider,
  createKithwireClient,
  builtinCardRenderers,
  type ChatTheme,
  createStandardTheme,
  type ThemeAppearance,
} from "@kithwire/chat-react-native";
import { findUser, getDemoToken, SEED, seedUserName } from "./src/seed";
import { platformServices } from "./src/platform-services";
import { ReviewSummaryCard } from "./src/cards/ReviewSummaryCard";

// The SDK's built-in cards (links, actions, Agent Input) plus the sample's
// own card. Who answered an action card is named through `resolveUserName`.
const cardRenderers = {
  ...builtinCardRenderers,
  "review.summary": ReviewSummaryCard,
};
import { PickerScreen } from "./src/screens/PickerScreen";
import { ChannelListScreen } from "./src/screens/ChannelListScreen";
import { VisualReviewScreen } from "./src/screens/VisualReviewScreen";
import { ChatScreen } from "./src/screens/ChatScreen";
import { ConnectedChatScreen } from "./src/screens/ConnectedChatScreen";
import { useCurrentUser } from "./src/useCurrentUser";
import type { RootStackParamList } from "./src/navigation";

const Stack = createNativeStackNavigator<RootStackParamList>();

export function App() {
  const [preference, setPreference] = useState<AppearancePreference>("system");
  const system = useColorScheme() === "dark" ? "dark" : "light";
  const appearance: ThemeAppearance =
    preference === "system" ? system : preference;
  const theme = useMemo(
    () => createStandardTheme({ appearance }),
    [appearance],
  );
  const { userId, setUserId, ready } = useCurrentUser();

  const client = useDemoClient(userId);

  if (!ready) return null;

  if (!userId || !client) {
    return (
      <SafeAreaProvider>
        <PickerScreen onPick={setUserId} theme={theme} />
      </SafeAreaProvider>
    );
  }

  return (
    <SafeAreaProvider>
      <NavigationContainer>
        <KithwireChatProvider
          client={client}
          userId={userId}
          theme={theme}
          cardRenderers={cardRenderers}
          resolveUserName={seedUserName}
          platformServices={platformServices}
        >
          <Stack.Navigator
            screenOptions={{
              headerStyle: { backgroundColor: theme.palette.surface },
              headerTintColor: theme.palette.text,
              headerBackButtonDisplayMode: "minimal",
              contentStyle: { backgroundColor: theme.palette.background },
              headerTitleStyle: { fontWeight: "700" },
            }}
          >
            <Stack.Screen
              name="Channels"
              component={ChannelListScreen}
              options={{
                title: "Kithwire Demo",
                headerRight: () => (
                  <ChannelsHeaderActions
                    preference={preference}
                    appearance={appearance}
                    theme={theme}
                    onNextAppearance={() =>
                      setPreference(NEXT_APPEARANCE[preference])
                    }
                    onSignOut={() => setUserId(null)}
                  />
                ),
              }}
            />
            <Stack.Screen
              name="VisualReview"
              component={VisualReviewScreen}
              options={{ title: "Component review" }}
            />
            <Stack.Screen
              name="Chat"
              component={ChatScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="ConnectedChat"
              component={ConnectedChatScreen}
              // <KithwireChannel> brings its own header.
              options={{ headerShown: false }}
            />
          </Stack.Navigator>
        </KithwireChatProvider>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}

/**
 * A fresh client whenever the picked user changes. KithwireChatProvider
 * connects on mount and disconnects on unmount, so replacing the client
 * closes the previous WebSocket.
 */
function useDemoClient(userId: string | null) {
  return useMemo(() => {
    const user = findUser(userId);
    if (!user) return null;
    return createKithwireClient({
      // The gateway root: the client adds the REST paths and /ws itself.
      url: SEED.gatewayUrl,
      getToken: () => getDemoToken(user.id),
      // Unanswered sends are kept in memory; pass
      // `storage: new MMKVCacheAdapter(mmkv)` to keep them across restarts.
    });
  }, [userId]);
}

type AppearancePreference = "system" | ThemeAppearance;
const NEXT_APPEARANCE: Record<AppearancePreference, AppearancePreference> = {
  system: "light",
  light: "dark",
  dark: "system",
};
const APPEARANCE_LABEL: Record<AppearancePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/** Appearance switch (system, light, dark) and sign-out in the channel list header. */
function ChannelsHeaderActions({
  preference,
  appearance,
  theme,
  onNextAppearance,
  onSignOut,
}: {
  preference: AppearancePreference;
  appearance: ThemeAppearance;
  theme: ChatTheme;
  onNextAppearance: () => void;
  onSignOut: () => void;
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center" }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Appearance: ${APPEARANCE_LABEL[preference]}`}
        testID={`appearance-${preference}-${appearance}`}
        onPress={onNextAppearance}
        style={{
          minHeight: 48,
          justifyContent: "center",
          paddingHorizontal: 8,
        }}
      >
        <Text style={{ color: theme.palette.primary }}>
          {APPEARANCE_LABEL[preference]}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Sign out"
        onPress={onSignOut}
        hitSlop={8}
        style={({ pressed }) => [
          styles.signOut,
          pressed && styles.signOutPressed,
        ]}
      >
        <Text style={[styles.signOutText, { color: theme.palette.primary }]}>
          Sign out
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  signOut: {
    minHeight: 48,
    minWidth: 48,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  signOutPressed: {
    opacity: 0.8,
  },
  signOutText: {
    fontSize: 15,
    fontWeight: "600",
  },
});
