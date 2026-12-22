import { Logger, References } from "effect";

interface CapturedLog {
  readonly level: string;
  readonly message: string;
  readonly cause: boolean;
  readonly annotations: Readonly<Record<string, unknown>>;
}

// Effect's TestClock logs this when a sleep waits more than its 1 s
// warningDelay of real time: a real Postgres query under a TestClock-timed
// repository call can, when the suite runs under load. It is the test
// runtime's diagnostic, not the gateway's (effect/testing/TestClock warningMessage,
// not exported), so it is shown on stderr instead of captured.
const TEST_CLOCK_WARNING =
  "A test is using time, but is not advancing the test clock";

// Replaces the default logger, so tests stay quiet and can assert on the logs
// the code under test wrote.
export const captureLogs = () => {
  const entries: Array<CapturedLog> = [];
  const layer = Logger.layer([
    Logger.make(({ logLevel, message, cause, fiber }) => {
      if (String(message).startsWith(TEST_CLOCK_WARNING)) {
        console.warn(String(message));
        return;
      }
      entries.push({
        level: logLevel,
        message: String(message),
        cause: cause.reasons.length > 0,
        annotations: fiber.getRef(References.CurrentLogAnnotations),
      });
    }),
  ]);
  return { entries, layer };
};
