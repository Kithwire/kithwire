import { describe, expect, it } from "vitest";
import { GatewayMetrics } from "../src/observability/metrics";

describe("gateway metrics", () => {
  it("counts WebSocket frames by type and result", async () => {
    const metrics = new GatewayMetrics();

    metrics.countFrame("message.send", "ok");
    metrics.countFrame("message.send", "ok");
    metrics.countFrame("message.send", 4029);
    metrics.countFrame("invalid", 4000);

    const text = await metrics.registry.metrics();
    expect(text).toContain(
      'kithwire_ws_frames_total{type="message.send",result="ok"} 2',
    );
    expect(text).toContain(
      'kithwire_ws_frames_total{type="message.send",result="4029"} 1',
    );
    expect(text).toContain(
      'kithwire_ws_frames_total{type="invalid",result="4000"} 1',
    );
  });

  it("exports separate ingress and egress coalescing counters by Kind", async () => {
    const metrics = new GatewayMetrics();
    for (const kind of ["text", "reasoning", "activity"] as const) {
      metrics.streamIngressCoalesced.inc({ kind });
      metrics.streamEgressCoalesced.inc({ kind }, 2);
    }
    const text = await metrics.registry.metrics();
    for (const kind of ["text", "reasoning", "activity"])
      for (const [direction, count] of [
        ["ingress", 1],
        ["egress", 2],
      ])
        expect(text).toContain(
          `kithwire_stream_${direction}_coalesced_total{kind="${kind}"} ${count}`,
        );
  });

  it("serves a registered gauge with the value its owner reads", async () => {
    const metrics = new GatewayMetrics();
    let open = 3;
    metrics.registerGauge({
      name: "test_open",
      help: "Open",
      read: () => open,
    });

    expect(await metrics.registry.metrics()).toMatch(/^test_open 3$/m);
    open = 1;
    expect(await metrics.registry.metrics()).toMatch(/^test_open 1$/m);
  });

  it("includes the process and event loop metrics", async () => {
    const text = await new GatewayMetrics().registry.metrics();

    for (const name of [
      "process_cpu_user_seconds_total",
      "process_resident_memory_bytes",
      "nodejs_heap_size_used_bytes",
      "nodejs_eventloop_lag_seconds",
    ])
      expect(text).toContain(name);
  });
});
