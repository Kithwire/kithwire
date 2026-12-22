import { type ContainerSample, dockerStats } from "./docker-probe";
import {
  PostgresProbe,
  type StatementSample,
  type PostgresWaits,
} from "./postgres-probe";
import {
  type CumulativeHistogram,
  cumulativeHistogram,
  metricValue,
  parsePrometheus,
  type Sample,
} from "./prometheus";

export const SCRAPED_GAUGES = [
  "kithwire_ws_connections",
  "kithwire_listener_topics",
  "process_resident_memory_bytes",
  "process_heap_bytes",
  "process_open_fds",
  "nodejs_heap_size_used_bytes",
  "nodejs_heap_size_total_bytes",
  "nodejs_eventloop_lag_mean_seconds",
  "nodejs_eventloop_lag_p99_seconds",
  "nodejs_eventloop_lag_max_seconds",
  "nodejs_active_handles_total",
] as const;
export const SCRAPED_COUNTERS = [
  "kithwire_messages_sent_total",
  "kithwire_stream_frames_total",
  "kithwire_rate_limit_rejections_total",
  "kithwire_listener_reconnects_total",
  "kithwire_post_commit_notify_failures_total",
  "process_cpu_seconds_total",
] as const;
/** Counted per `type/result` label pair. */
export const FRAMES_COUNTER = "kithwire_ws_frames_total";
export const SCRAPED_HISTOGRAMS = [
  "kithwire_db_query_seconds",
  "kithwire_notify_broadcast_seconds",
  "kithwire_post_commit_notify_seconds",
  "nodejs_gc_duration_seconds",
] as const;

export interface ScrapePoint {
  at: number;
  gauges: Record<string, number>;
  counters: Record<string, number>;
  histograms: Record<string, CumulativeHistogram>;
  /** Received WebSocket frames by `type/result`. */
  frames: Record<string, number>;
  /** pg_stat_activity of the gateway's database by state, plus `total`; only with --pg-url. */
  postgres?: Record<string, number>;
  postgresWaits?: PostgresWaits;
  /** Cumulative pg_stat_statements by queryid; with --pg-url when the extension is installed. */
  statements?: Record<string, StatementSample>;
  /** `docker stats` of --containers. */
  containers?: Record<string, ContainerSample>;
}

function frames(samples: readonly Sample[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const sample of samples)
    if (sample.name === FRAMES_COUNTER)
      counts[`${sample.labels["type"]}/${sample.labels["result"]}`] =
        sample.value;
  return counts;
}

function pick(samples: readonly Sample[], names: readonly string[]) {
  const values: Record<string, number> = {};
  for (const name of names) {
    const value = metricValue(samples, name);
    if (value !== undefined) values[name] = value;
  }
  return values;
}

/** Scrapes /metrics (and Postgres and container stats) every interval; a failed scrape is counted, not fatal. */
export class Scraper {
  readonly points: ScrapePoint[] = [];
  readonly failures: string[] = [];
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> = Promise.resolve();

  private constructor(
    private readonly metricsUrl: string,
    readonly postgres: PostgresProbe | undefined,
    private readonly containers: readonly string[],
  ) {}

  static async create(
    httpUrl: string,
    pgUrl: string | undefined,
    containers: readonly string[],
  ) {
    const probe = pgUrl ? await PostgresProbe.connect(pgUrl) : undefined;
    return new Scraper(`${httpUrl}/metrics`, probe, containers);
  }

  start(intervalMs: number): void {
    const scrape = () => {
      this.inFlight = this.scrape().catch((error: unknown) => {
        this.failures.push(String(error));
      });
    };
    scrape();
    this.timer = setInterval(scrape, intervalMs);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.inFlight;
    await this.scrape().catch((error: unknown) => {
      this.failures.push(String(error));
    });
    await this.postgres?.end();
  }

  private async probes(): Promise<Partial<ScrapePoint>> {
    const { postgres, containers } = this;
    const [activity, statements, stats, waits] = await Promise.all([
      postgres?.activity(),
      postgres?.hasStatements ? postgres.statements() : undefined,
      containers.length > 0 ? dockerStats(containers) : undefined,
      postgres?.waits(),
    ]);
    return {
      ...(activity ? { postgres: activity } : {}),
      ...(waits ? { postgresWaits: waits } : {}),
      ...(statements ? { statements } : {}),
      ...(stats ? { containers: stats } : {}),
    };
  }

  private async scrape(): Promise<void> {
    const at = Date.now();
    const [response, probed] = await Promise.all([
      fetch(this.metricsUrl),
      this.probes(),
    ]);
    if (!response.ok) throw new Error(`/metrics answered ${response.status}`);
    const samples = parsePrometheus(await response.text());
    const histograms: Record<string, CumulativeHistogram> = {};
    for (const name of SCRAPED_HISTOGRAMS) {
      const histogram = cumulativeHistogram(samples, name);
      if (histogram) histograms[name] = histogram;
    }
    this.points.push({
      at,
      gauges: pick(samples, SCRAPED_GAUGES),
      counters: pick(samples, SCRAPED_COUNTERS),
      histograms,
      frames: frames(samples),
      ...probed,
    });
  }
}
