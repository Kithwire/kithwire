import React from "react";

export const View = (props: Record<string, any>) =>
  React.createElement("View", props);
export const Text = (props: Record<string, any>) =>
  React.createElement("Text", props);
export const Pressable = (props: Record<string, any>) =>
  React.createElement("Pressable", props);
export const TextInput = (props: Record<string, any>) =>
  React.createElement("TextInput", props);
export const Image = (props: Record<string, any>) =>
  React.createElement("Image", props);
export const FlatList = (props: Record<string, any>) =>
  React.createElement("FlatList", props);
export const RefreshControl = (props: Record<string, any>) =>
  React.createElement("RefreshControl", props);
export const ActivityIndicator = (props: Record<string, any>) =>
  React.createElement("ActivityIndicator", props);
export const StyleSheet = {
  create: <T extends Record<string, any>>(styles: T): T => styles,
};
export const Linking = {
  openURL: async (_url: string) => {},
};

export const Modal = (props: Record<string, any>) =>
  React.createElement("Modal", props);
export const ScrollView = (props: Record<string, any>) =>
  React.createElement("ScrollView", props);
export const SafeAreaView = (props: Record<string, any>) =>
  React.createElement("SafeAreaView", props);
export const KeyboardAvoidingView = (props: Record<string, any>) =>
  React.createElement("KeyboardAvoidingView", props);
const keyboardListeners = new Set<() => void>();
export const Keyboard = {
  addListener(event: string, listener: () => void) {
    if (event === "keyboardDidShow") keyboardListeners.add(listener);
    return { remove: () => void keyboardListeners.delete(listener) };
  },
};
export function showKeyboard() {
  for (const listener of [...keyboardListeners]) listener();
}
export const Platform = {
  OS: "ios" as "ios" | "android" | "web",
  select: <T>(specifics: {
    ios?: T;
    android?: T;
    default?: T;
  }): T | undefined => specifics.ios ?? specifics.default,
};
export const Dimensions = {
  get: (_dim: "window" | "screen") => ({
    width: 390,
    height: 844,
    scale: 3,
    fontScale: 1,
  }),
};
export const useWindowDimensions = () => ({
  width: 390,
  height: 844,
  scale: 3,
  fontScale: 1,
});
export const findNodeHandle = (_node: unknown): number | null => 1;
export const Alert = {
  alert: (..._args: unknown[]) => {},
};
export const AccessibilityInfo = {
  isReduceMotionEnabled: async () => false,
  announceForAccessibility: (_text: string) => {},
  setAccessibilityFocus: (_tag: number) => {},
  addEventListener: (
    _event: string,
    _listener: (enabled: boolean) => void,
  ) => ({
    remove: () => {},
  }),
};
export const useColorScheme = (): "light" | "dark" | null => "light";

type AppStateListener = (state: string) => void;
const appStateListeners = new Set<AppStateListener>();
/** `AppState` as tests drive it: `AppState.set("background")` plays a change. */
export const AppState = {
  currentState: "active",
  addEventListener(_type: "change", listener: AppStateListener) {
    appStateListeners.add(listener);
    return { remove: () => void appStateListeners.delete(listener) };
  },
  set(state: string) {
    AppState.currentState = state;
    for (const listener of [...appStateListeners]) listener(state);
  },
};
