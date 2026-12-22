import path from "node:path";
import dotenv from "dotenv";
import { Cause, Effect, Exit, Layer, Runtime } from "effect";
// Subpath import: the package root also loads its Redis client.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import { isProduction, loadConfig } from "./config";
import { GATEWAY_OPTION_DEFAULTS } from "./gateway";
import { gatewayProgram } from "./gateway-program";

// Load .env from repo root (works whether cwd is root or packages/gateway)
dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../../.env") });

// Ends when something other than SIGTERM and SIGINT (which runMain handles)
// asks the gateway to stop: SIGHUP, or, in development, the closing of stdin.
// tsx watch spawns this as a child; when the watcher dies, stdin closes but
// signals may not propagate.
const stopRequested = Effect.gen(function* () {
  const watched = !(yield* isProduction) && process.stdin.readable;
  return yield* Effect.callback<void>((resume) => {
    const stop = () => resume(Effect.void);
    process.once("SIGHUP", stop);
    if (watched) {
      process.stdin.resume();
      process.stdin.once("end", stop);
    }
    return Effect.sync(() => {
      process.off("SIGHUP", stop);
      process.stdin.off("end", stop);
    });
  });
});

const gateway = Effect.gen(function* () {
  const config = yield* loadConfig;
  return yield* Layer.launch(
    gatewayProgram(config, {
      host: "0.0.0.0",
      ...GATEWAY_OPTION_DEFAULTS,
      logDestination: process.stdout,
    }),
  );
});

// A stop by signal is a clean exit; anything else keeps runMain's exit codes.
const exitCode: Runtime.Teardown = (exit, onExit) =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
    ? onExit(0)
    : Runtime.defaultTeardown(exit, onExit);

NodeRuntime.runMain(Effect.raceFirst(gateway, stopRequested), {
  teardown: exitCode,
});
