import { useCallback, useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Persists the selected demo user across app launches.
 *
 * RN analogue of the web sample's localStorage + ?user= param trick.
 * We can't do multi-tab side-by-side on a single simulator the way the
 * web sample can, so this is simpler: single user stored in
 * AsyncStorage, sign-out clears it and returns to the picker.
 *
 * Run two simulators (iOS + Android), or a simulator + web, to chat
 * between identities.
 */
const STORAGE_KEY = "@kithwire-demo-user";

export function useCurrentUser() {
  const [userId, setUserIdState] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((value) => {
        if (!mounted) return;
        setUserIdState(value);
        setReady(true);
      })
      .catch((error: unknown) => {
        console.warn("Could not read the remembered demo user", error);
        if (mounted) setReady(true);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const setUserId = useCallback((id: string | null) => {
    setUserIdState(id);
    const saved = id
      ? AsyncStorage.setItem(STORAGE_KEY, id)
      : AsyncStorage.removeItem(STORAGE_KEY);
    saved.catch((error: unknown) =>
      console.warn("Could not remember the demo user", error),
    );
  }, []);

  return { userId, setUserId, ready };
}
