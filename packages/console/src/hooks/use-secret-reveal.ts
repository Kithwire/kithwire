"use client";

import { useCallback, useRef, useState } from "react";

/**
 * A one-time secret or link the Admin API answers once, held only for its reveal.
 *
 * `reveal` and `revealValue` resolve to `void`, so nothing of the secret ever
 * reaches TanStack's mutation cache. `forget` ends the reveal and discards any
 * in-flight answer so a dismissed dialog never reopens showing a stale secret.
 */
export function useSecretReveal() {
  const [secret, setSecret] = useState<string | null>(null);
  const awaited = useRef(0);

  const revealValue = useCallback(
    async <T>(
      answer: Promise<T>,
      extract: (result: T) => string,
    ): Promise<void> => {
      const request = ++awaited.current;
      const result = await answer;
      if (awaited.current === request) setSecret(extract(result));
    },
    [],
  );

  const reveal = useCallback(
    (answer: Promise<{ readonly secret: string }>): Promise<void> =>
      revealValue(answer, (value) => value.secret),
    [revealValue],
  );

  const forget = useCallback(() => {
    awaited.current++;
    setSecret(null);
  }, []);

  return { secret, reveal, revealValue, forget };
}
