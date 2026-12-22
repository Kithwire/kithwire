import { Effect } from "effect";
import { expect, it } from "vitest";
import { makeNotificationHandlers } from "../src/fanout/notifier";
import { DEFAULT_FANOUT_RETRY } from "../src/fanout/fanout-retry";
import { gatewayLayer } from "../src/gateway-layer";
import { testConfig } from "./helpers/gateway";

// Opt-in CPU measurement of the actual notifier handler, excluding PG/network intake.
it.skipIf(process.env["NOTIFICATION_CPU"] !== "1")(
  "measures irrelevant notifications without full message decoding",
  async () => {
    const count = 100_000;
    const payload = JSON.stringify({
      id: 1,
      channel_id: "3f000000-0000-4000-8000-000000000001",
      sender_id: "cpu-sender",
      type: "text",
      content: "x".repeat(650),
      metadata: {},
      created_at: "2026-10-08T00:00:00.000Z",
      channel_type: "pair",
      client_msg_id: "cpu",
      parent_id: null,
    });
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const handlers =
            yield* makeNotificationHandlers(DEFAULT_FANOUT_RETRY);
          const notification = { channel: "msg_s3f", payload, processId: 0 };
          for (let i = 0; i < 10_000; i++)
            yield* handlers.message(notification);
          const samples: number[] = [];
          for (let run = 0; run < 5; run++) {
            const before = process.cpuUsage();
            for (let i = 0; i < count; i++)
              yield* handlers.message(notification);
            const cpu = process.cpuUsage(before);
            samples.push((cpu.user + cpu.system) / count);
          }
          samples.sort((a, b) => a - b);
          process.stdout.write(
            JSON.stringify({
              payloadBytes: Buffer.byteLength(payload),
              notificationsPerSample: count,
              cpuMicrosecondsPerIrrelevantNotification: samples[2],
              samples,
            }) + "\n",
          );
          expect(samples[2]).toBeGreaterThan(0);
        }),
      ).pipe(
        Effect.provide(
          gatewayLayer(testConfig(), {
            listenerProbe: {
              intervalMs: 30_000,
              timeoutMs: 2000,
              hardTimeoutMs: 20_000,
            },
            fanoutRetry: DEFAULT_FANOUT_RETRY,
          }),
        ),
      ),
    );
  },
);
