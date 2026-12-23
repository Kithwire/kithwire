import type { ClientFrame, ErrorCode } from "@kithwire/chat-core";
import { Context, Layer } from "effect";
import {
  Counter,
  collectDefaultMetrics,
  Gauge,
  Histogram,
  Registry,
} from "prom-client";

const LATENCY_BUCKETS = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5];

// A frame that never decoded to a known type is counted as "invalid".
export type FrameLabel = ClientFrame["type"] | "invalid";
// "ok", or the error code the frame was answered with.
export type FrameResult = "ok" | ErrorCode;
// Why an upgrade request was refused before the upgrade: the process's
// setup bound (503), its user's connection limit (429), or shutdown (503).
export type AdmissionRefusal =
  | "setup_limit"
  | "setup_rate"
  | "user_limit"
  | "stopping";

// What became of one webhook delivery: of an attempt (delivered; failed, to
// be retried; dead, no attempt left), of a claim given back unsent because
// its endpoint changed (released), or of a delivery that waited past
// retention (expired).
export type WebhookOutcome =
  | "delivered"
  | "failed"
  | "dead"
  | "released"
  | "expired";

// What became of one push: of an attempt (sent; failed, to be retried; dead,
// given up on; unregistered, its device forgotten), or of a push that waited
// too long to matter (expired).
export type PushOutcome =
  | "sent"
  | "failed"
  | "dead"
  | "unregistered"
  | "expired";

export interface GaugeDefinition {
  readonly name: string;
  readonly help: string;
  // Read when /metrics is scraped.
  readonly read: () => number;
}

export class GatewayMetrics {
  readonly registry = new Registry();
  readonly messagesSent = new Counter({
    name: "kithwire_messages_sent_total",
    help: "Successfully stored messages; use rate() for messages per second",
    registers: [this.registry],
  });
  readonly streamFrames = new Counter({
    name: "kithwire_stream_frames_total",
    help: "Accepted ephemeral stream.update and stream.end frames; never persisted",
    registers: [this.registry],
  });
  readonly streamIngressCoalesced = new Counter({
    name: "kithwire_stream_ingress_coalesced_total",
    help: "Unstarted stream.update snapshots superseded before dispatch; no GCRA spend",
    labelNames: ["kind"] as const,
    registers: [this.registry],
  });
  readonly streamEgressCoalesced = new Counter({
    name: "kithwire_stream_egress_coalesced_total",
    help: "Queued stream.updated snapshots superseded while a recipient is backpressured",
    labelNames: ["kind"] as const,
    registers: [this.registry],
  });
  readonly cardActions = new Counter({
    name: "kithwire_card_actions_total",
    help: "Card Actions appended to a custom card's metadata._actions",
    registers: [this.registry],
  });
  readonly postCommitNotifySeconds = new Histogram({
    name: "kithwire_post_commit_notify_seconds",
    help: "Post-commit notification batch transaction latency, including pool wait",
    buckets: LATENCY_BUCKETS,
    registers: [this.registry],
  });
  readonly outboxProgressChecks = new Counter({
    name: "kithwire_outbox_progress_checks_total",
    help: "Successful outbox progress observations",
    registers: [this.registry],
  });
  readonly outboxProgressFailures = new Counter({
    name: "kithwire_outbox_progress_failures_total",
    help: "Failed outbox progress reads; recipients remain connected",
    registers: [this.registry],
  });
  readonly postCommitNotifyFailures = new Counter({
    name: "kithwire_post_commit_notify_failures_total",
    help: "Failed post-commit notification attempts; durable outbox retries",
    registers: [this.registry],
  });
  readonly broadcastLatency = new Histogram({
    name: "kithwire_notify_broadcast_seconds",
    help: "Time from receiving PG NOTIFY to broadcasting its message",
    buckets: LATENCY_BUCKETS,
    registers: [this.registry],
  });
  readonly rateLimitRejections = new Counter({
    name: "kithwire_rate_limit_rejections_total",
    help: "Rejected message sends due to rate limits",
    registers: [this.registry],
  });
  readonly uploadReservationsExpired = new Counter({
    name: "kithwire_upload_reservations_expired_total",
    help: "Upload reservations never attached to a message, deleted with their objects after expiry",
    registers: [this.registry],
  });
  readonly uploadCleanupFailures = new Counter({
    name: "kithwire_upload_cleanup_failures_total",
    help: "Failed upload cleanup sweeps; expired reservations and their objects are kept and retried",
    registers: [this.registry],
  });
  readonly uploadCleanupRefusedObjects = new Counter({
    name: "kithwire_upload_cleanup_refused_objects_total",
    help: "Objects storage refused to delete during upload cleanup; their reservations are kept and retried with backoff",
    registers: [this.registry],
  });
  readonly listenerProbeSeconds = new Histogram({
    name: "kithwire_listener_probe_seconds",
    help: "Successful LISTEN probe answer time, including gateway pauses",
    buckets: [0.001, 0.01, 0.1, 1, 2, 5, 10, 20, 30],
    registers: [this.registry],
  });
  readonly listenerProbeWaits = new Counter({
    name: "kithwire_listener_probe_waits_total",
    help: "LISTEN probes still awaiting an answer after the soft deadline and I/O poll",
    registers: [this.registry],
  });
  readonly listenerSlowProbes = new Counter({
    name: "kithwire_listener_slow_probes_total",
    help: "LISTEN probes answered at or beyond the soft timeout",
    registers: [this.registry],
  });
  readonly listenerLanesLost = new Counter({
    name: "kithwire_listener_lanes_lost_total",
    help: "Retired LISTEN lanes by reason",
    labelNames: ["reason"] as const,
    registers: [this.registry],
  });
  readonly listenerReconnects = new Counter({
    name: "kithwire_listener_reconnects_total",
    help: "Successful Postgres listener reconnects",
    registers: [this.registry],
  });
  readonly dbQuerySeconds = new Histogram({
    name: "kithwire_db_query_seconds",
    help: "Repository call duration, including the wait for a database connection",
    buckets: LATENCY_BUCKETS,
    registers: [this.registry],
  });
  readonly webhookRequestSeconds = new Histogram({
    name: "kithwire_webhook_request_seconds",
    help: "Duration of one webhook request, from sending to the response's status",
    buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10],
    registers: [this.registry],
  });
  readonly webhookDeliveryLatency = new Histogram({
    name: "kithwire_webhook_delivery_latency_seconds",
    help: "Time from an event to its successful webhook delivery, retries included",
    buckets: [0.05, 0.1, 0.5, 1, 5, 30, 120, 600, 3600, 21_600],
    registers: [this.registry],
  });
  private readonly webhookDeliveries = new Counter({
    name: "kithwire_webhook_deliveries_total",
    help: "Webhook deliveries by outcome (delivered, failed: to be retried, dead: no attempt left, released: claim given back unsent after an endpoint change, expired: waited past retention)",
    labelNames: ["outcome"] as const,
    registers: [this.registry],
  });
  readonly pushLatency = new Histogram({
    name: "kithwire_push_latency_seconds",
    help: "Time from queueing a push to Firebase accepting it, retries included",
    buckets: [0.05, 0.1, 0.5, 1, 5, 30, 120, 600, 3600],
    registers: [this.registry],
  });
  private readonly pushes = new Counter({
    name: "kithwire_pushes_total",
    help: "Pushes by outcome (sent: accepted by Firebase, failed: to be retried, dead: given up on, unregistered: the device is gone and forgotten, expired: waited too long)",
    labelNames: ["outcome"] as const,
    registers: [this.registry],
  });
  private readonly wsAdmissionsRefused = new Counter({
    name: "kithwire_ws_admissions_refused_total",
    help: "WebSocket upgrade requests refused before the upgrade, by reason (setup_limit, setup_rate, user_limit, stopping)",
    labelNames: ["reason"] as const,
    registers: [this.registry],
  });
  private readonly wsFrames = new Counter({
    name: "kithwire_ws_frames_total",
    help: "WebSocket frames received, by frame type and result (ok or error code)",
    labelNames: ["type", "result"] as const,
    registers: [this.registry],
  });

  constructor() {
    // Process, heap, event loop and file descriptor metrics.
    collectDefaultMetrics({ register: this.registry });
  }

  countFrame(type: FrameLabel, result: FrameResult): void {
    this.wsFrames.inc({ type, result: String(result) });
  }

  countWebhookDelivery(outcome: WebhookOutcome, count = 1): void {
    this.webhookDeliveries.inc({ outcome }, count);
  }

  countPush(outcome: PushOutcome, count = 1): void {
    this.pushes.inc({ outcome }, count);
  }

  countRefusedAdmission(reason: AdmissionRefusal): void {
    this.wsAdmissionsRefused.inc({ reason });
  }

  // A gauge whose owner supplies its value.
  registerGauge({ name, help, read }: GaugeDefinition): void {
    new Gauge({
      name,
      help,
      registers: [this.registry],
      collect() {
        this.set(read());
      },
    });
  }
}

export class Metrics extends Context.Service<Metrics, GatewayMetrics>()(
  "@kithwire/gateway/observability/Metrics",
) {
  // One registry per gateway instance: every layer build makes a new one.
  static readonly layer = Layer.sync(Metrics, () => new GatewayMetrics());
}
