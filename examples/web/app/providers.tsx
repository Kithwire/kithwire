"use client";

import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  builtinCardRenderers,
  createKithwireClient,
  KithwireChatProvider,
  type ThemeAppearance,
  LocalStorageCacheAdapter,
  useConnectionState,
} from "@kithwire/chat-react";
import { SEED, findUser, getDemoToken, seedUserName } from "./seed";
import { ReviewSummaryCard } from "./cards/ReviewSummaryCard";

// The SDK's built-in cards (links, actions, Agent Input) plus the sample's
// own card. Who answered an action card is named through `resolveUserName`.
const cardRenderers = {
  ...builtinCardRenderers,
  "review.summary": ReviewSummaryCard,
};

const STORAGE_KEY = "kithwire-demo-user";
const APPEARANCE_KEY = "kithwire-demo-appearance";

/** The sample's appearance setting; "system" follows the OS. */
export type AppearanceSetting = ThemeAppearance | "system";
const isAppearance = (value: string | null): value is AppearanceSetting =>
  value === "system" || value === "light" || value === "dark";

/**
 * Top-level client boundary for the sample app. It:
 *
 *   1. Loads the selected demo user from localStorage (Alice / Bob).
 *   2. If none is selected, renders a picker.
 *   3. Creates a client whose tokens come from the demo session backend.
 *   4. Wraps children in KithwireChatProvider so the SDK hooks and
 *      `<KithwireChannel>` work.
 *
 * The client is memoised per-user so switching identities tears down the
 * previous WebSocket cleanly (see the KithwireChatProvider useEffect cleanup).
 */
export function Providers({ children }: { children: ReactNode }) {
  const [userId, setUserId] = useState<string | null>(null);
  const [appearance, setAppearance] = useState<AppearanceSetting>("system");
  const [hydrated, setHydrated] = useState(false);

  // A `?user=alice` query param overrides localStorage. This lets you
  // open two browser tabs as different users in the SAME browser profile
  // — localStorage is shared across tabs, so without this you'd only
  // ever see one identity at a time.
  useEffect(() => {
    const paramUser = new URLSearchParams(window.location.search).get("user");
    setUserId(paramUser ?? localStorage.getItem(STORAGE_KEY));
    const stored = localStorage.getItem(APPEARANCE_KEY);
    if (isAppearance(stored)) setAppearance(stored);
    setHydrated(true);
  }, []);

  const client = useMemo(() => {
    const user = findUser(userId);
    if (!user) return null;
    return createKithwireClient({
      // The gateway root: the client adds the REST paths and /ws itself.
      url: SEED.gatewayUrl,
      getToken: () => getDemoToken(user.id),
      // Unanswered sends survive a reload; the default keeps them in memory.
      storage: new LocalStorageCacheAdapter(),
    });
  }, [userId]);

  function handleSignIn(id: string) {
    localStorage.setItem(STORAGE_KEY, id);
    setUserId(id);
  }

  function handleSignOut() {
    localStorage.removeItem(STORAGE_KEY);
    setUserId(null);
  }

  function handleAppearanceChange(value: AppearanceSetting) {
    localStorage.setItem(APPEARANCE_KEY, value);
    setAppearance(value);
  }

  // Avoid an SSR/CSR flash of the picker before localStorage is read.
  if (!hydrated) return null;

  if (!userId || !client) {
    return (
      <div data-kithwire-appearance={appearance}>
        <UserPicker onPick={handleSignIn} />
      </div>
    );
  }

  return (
    <AppearanceContext.Provider
      value={{ appearance, setAppearance: handleAppearanceChange }}
    >
      <KithwireChatProvider
        appearance={appearance}
        client={client}
        userId={userId}
        cardRenderers={cardRenderers}
        resolveUserName={seedUserName}
      >
        <SignOutContext.Provider value={handleSignOut}>
          <SessionGate onSignOut={handleSignOut}>{children}</SessionGate>
        </SignOutContext.Provider>
      </KithwireChatProvider>
    </AppearanceContext.Provider>
  );
}

const AppearanceContext = createContext<{
  appearance: AppearanceSetting;
  setAppearance: (appearance: AppearanceSetting) => void;
}>({ appearance: "system", setAppearance: () => {} });
export const useAppearance = () => useContext(AppearanceContext);
const SignOutContext = createContext<() => void>(() => {});
export const useSignOut = () => useContext(SignOutContext);

function UserPicker({ onPick }: { onPick: (id: string) => void }) {
  return (
    <div className="picker">
      <div className="picker-card">
        <h1>Kithwire Chat Demo</h1>
        <p>
          Pick an identity to try the chat. Open another tab as the other user
          to watch messages flow live.
        </p>
        <div className="picker-users">
          {SEED.users.map((u) => (
            <button
              key={u.id}
              type="button"
              className="picker-user"
              onClick={() => onPick(u.id)}
            >
              Sign in as {u.displayName}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

function SessionGate({
  children,
  onSignOut,
}: {
  children: ReactNode;
  onSignOut: () => void;
}) {
  const state = useConnectionState();
  if (state !== "unauthorized") return children;
  return (
    <div className="picker">
      <div className="picker-card" role="alert">
        <h2>Session ended</h2>
        <p>Sign in again to continue chatting.</p>
        <button type="button" className="picker-user" onClick={onSignOut}>
          Sign in again
        </button>
      </div>
    </div>
  );
}
