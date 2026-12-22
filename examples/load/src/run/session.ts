import { Ledger } from "../accounting/ledger";
import { WorkerLedger } from "../accounting/worker-ledger";
import { delay } from "../concurrency";
import type { DriverConfig } from "../driver/context";
import type { Commands } from "../driver/protocol";
import { Stats } from "../driver/stats";
import { WorkerPool } from "../driver/worker-pool";
import { channelsByUser, type Fixture, type FixtureUser } from "../fixture";
import {
  checkFeasibility,
  type Demand,
  describeViolations,
  type Limits,
  peakDemand,
} from "../limits";
import { demandOf, type TrafficPlan } from "../plan";
import { partition } from "./partition";
import { probeFloorId } from "./probe";

const DRAIN_POLL_MS = 250;
const DRAIN_MAX_MS = 300_000;

export class LimitError extends Error {}

/** One run's workers, ledger and merged stats; the scenarios drive it phase by phase. */
export class RunSession {
  readonly stats = new Stats(Date.now);
  readonly ledger: Ledger;
  readonly connected = new Set<string>();
  /** The demand of every plan started, for the report. */
  readonly demands: Array<ReturnType<typeof peakDemand>> = [];
  private readonly members = new Map<string, string[]>();
  private readonly recipients = new Map<string, Set<string>>();
  private readonly channels: Map<string, string[]>;
  private readonly owner: Map<string, number>;
  private readonly pool: WorkerPool;
  private floorId: number | undefined;

  constructor(
    readonly fixture: Fixture,
    readonly participants: readonly FixtureUser[],
    readonly limits: Limits,
    readonly config: DriverConfig,
    workers: number,
    settleAfterMs: number,
  ) {
    for (const channel of fixture.channels)
      this.members.set(channel.id, channel.members);
    this.channels = channelsByUser(fixture);
    this.ledger = new Ledger((channelId, senderId) =>
      this.recipientsOf(channelId, senderId),
    );
    const { data, owner } = partition(
      participants,
      this.channels,
      workers,
      config,
    );
    this.owner = owner;
    const accounting = new WorkerLedger(
      this.ledger,
      data.length,
      settleAfterMs,
    );
    this.pool = WorkerPool.start(data, (worker, batch, through) =>
      accounting.record(worker, batch, through),
    );
  }

  channelsOf(userId: string): string[] {
    return this.channels.get(userId) ?? [];
  }

  async connect(spreadMs: number): Promise<number> {
    const replies = await this.pool.all("connect", { spreadMs });
    this.connected.clear();
    for (const reply of replies)
      for (const id of reply.connected) this.connected.add(id);
    this.recipients.clear();
    return this.connected.size;
  }

  /** Throws LimitError when the demand does not fit the limits; records it for the report otherwise. */
  require(demand: Demand): void {
    const violations = checkFeasibility(demand, this.limits);
    if (violations.length > 0)
      throw new LimitError(describeViolations(violations));
    this.demands.push(peakDemand(demand));
  }

  /** Starts a plan after checking it fits the limits; throws LimitError when it does not. */
  async start(plan: TrafficPlan): Promise<void> {
    this.require(demandOf(plan, this.connected));
    this.floorId ??= await this.probeFloor();
    const floorId = this.floorId;
    await this.pool.all("traffic", (worker) => ({
      floorId,
      senders: plan.senders.filter((p) => this.owner.get(p.userId) === worker),
      streamers: plan.streamers.filter(
        (p) => this.owner.get(p.userId) === worker,
      ),
      readers: plan.readers.filter((p) => this.owner.get(p.userId) === worker),
    }));
  }

  async stop(): Promise<void> {
    await this.pool.all("stop", {});
  }

  async recover(request: Commands["recover"]["request"]): Promise<number> {
    const replies = await this.pool.all("recover", request);
    return replies.reduce((total, reply) => total + reply.recovered.length, 0);
  }

  /**
   * Waits while the deliveries still owed keep arriving: until none is owed,
   * none arrived for `stallMs`, or DRAIN_MAX_MS passed. A gateway working off
   * a backlog is waited for, so its backlog shows as latency, not loss.
   */
  async drain(stallMs: number): Promise<number> {
    const started = Date.now();
    let owed = this.ledger.outstanding();
    let progressAt = started;
    while (
      owed > 0 &&
      Date.now() - progressAt < stallMs &&
      Date.now() - started < DRAIN_MAX_MS
    ) {
      await delay(DRAIN_POLL_MS);
      const now = this.ledger.outstanding();
      if (now < owed) progressAt = Date.now();
      owed = now;
    }
    return owed;
  }

  /** Merges the workers' stats since the last collect into `into`. */
  async collect(into: Stats = this.stats): Promise<void> {
    for (const snapshot of await this.pool.all("collect", {}))
      into.merge(snapshot);
  }

  async close(): Promise<void> {
    await this.pool.all("close", {});
    await this.pool.terminate();
  }

  /** Connected members other than the sender: the ack, not an echo, is the sender's copy. */
  /** The sync floor for every recovery of this run, probed once with a connected member's session. */
  private probeFloor(): Promise<number> {
    const prober = this.participants.find(
      (user) => this.connected.has(user.id) && this.channelsOf(user.id)[0],
    );
    if (!prober) throw new Error("No connected participant to probe with");
    return probeFloorId(
      this.config.httpUrl,
      prober.token,
      this.channelsOf(prober.id)[0]!,
    );
  }

  private recipientsOf(
    channelId: string,
    senderId: string,
  ): ReadonlySet<string> {
    let online = this.recipients.get(channelId);
    if (!online) {
      online = new Set(
        (this.members.get(channelId) ?? []).filter((id) =>
          this.connected.has(id),
        ),
      );
      this.recipients.set(channelId, online);
    }
    return new Set([...online].filter((id) => id !== senderId));
  }
}
