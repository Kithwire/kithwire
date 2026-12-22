import type {
  FetchLike,
  FetchRequest,
  FetchResponse,
  KithwireServerDeps,
} from "../../http";
import { createKithwireServer } from "../../kithwire-server";

export const BASE_URL = "https://kithwire.test";
export const API_KEY = "kithwire_sk_test";

/** A request as the SDK sent it. */
export interface SentRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
}

/** What the gateway does with one request: answer, or fail to. */
export type Reply = (request: FetchRequest) => Promise<FetchResponse>;

export const answer =
  (
    status: number,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Reply =>
  async () => ({
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    text: async () =>
      body === undefined
        ? ""
        : typeof body === "string"
          ? body
          : JSON.stringify(body),
  });

/** The connection fails before any response. */
export const networkFailure: Reply = async () => {
  throw new TypeError("fetch failed");
};

/** No response ever arrives; the request ends only when it is aborted. */
export const noAnswer: Reply = ({ signal }) =>
  new Promise((_, reject) =>
    signal.addEventListener("abort", () =>
      reject(new DOMException("This operation was aborted", "AbortError")),
    ),
  );

/** No response ever arrives, and the abort is ignored: a fetch that does not honour its signal. */
export const stalled: Reply = () => new Promise(() => {});

/** A fetch that records each request and answers with the next scripted reply (the last one repeats). */
export class FakeGateway {
  readonly requests: SentRequest[] = [];
  private replies: Reply[] = [];

  script(...replies: Reply[]): void {
    this.replies = replies;
  }

  readonly fetch: FetchLike = (url, init) => {
    const { pathname, searchParams } = new URL(url);
    this.requests.push({
      method: init.method,
      path: pathname,
      query: Object.fromEntries(searchParams),
      headers: init.headers,
      body: init.body === undefined ? undefined : JSON.parse(init.body),
    });
    const reply =
      this.replies.length > 1 ? this.replies.shift() : this.replies[0];
    if (reply === undefined)
      throw new Error(`No reply scripted for ${init.method} ${pathname}`);
    return reply(init);
  };
}

/** Time that passes only when a test fires the next timer. */
export class ManualClock {
  /** How long each fired timer had been set for, in firing order. */
  readonly waits: number[] = [];
  private time = 0;
  private timers: Array<{ at: number; ms: number; run: () => void }> = [];

  readonly now = (): number => this.time;

  readonly schedule = (run: () => void, ms: number): (() => void) => {
    const timer = { at: this.time + ms, ms, run };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((pending) => pending !== timer);
    };
  };

  /** Timers set and neither fired nor cancelled. */
  get pending(): number {
    return this.timers.length;
  }

  /** Fires the earliest pending timer, moving time to it; false when none is pending. */
  fireNext(): boolean {
    const [next] = [...this.timers].sort((a, b) => a.at - b.at);
    if (next === undefined) return false;
    this.timers = this.timers.filter((pending) => pending !== next);
    this.time = next.at;
    this.waits.push(next.ms);
    next.run();
    return true;
  }
}

/** Lets everything that is ready to run, run. */
export const flush = async (): Promise<void> => {
  for (let tick = 0; tick < 50; tick += 1) await Promise.resolve();
};

/** Lets `call` run, firing each timer it waits on, until it settles. */
export async function settle<T>(
  clock: ManualClock,
  call: Promise<T>,
): Promise<T> {
  let settled = false;
  const done = () => {
    settled = true;
  };
  call.then(done, done);
  await flush();
  while (!settled && clock.fireNext()) await flush();
  return call;
}

export function createTestClient(
  options: Partial<Parameters<typeof createKithwireServer>[0]> = {},
  deps: Partial<KithwireServerDeps> = {},
) {
  const gateway = new FakeGateway();
  const clock = new ManualClock();
  let requests = 0;
  const kithwire = createKithwireServer(
    {
      baseUrl: BASE_URL,
      apiKey: API_KEY,
      applicationId: "demo",
      fetch: gateway.fetch,
      ...options,
    },
    {
      schedule: clock.schedule,
      now: clock.now,
      random: () => 0.5,
      uuid: () => `request-${++requests}`,
      ...deps,
    },
  );
  return { kithwire, gateway, clock };
}

/** The error `call` rejects with; fails when it resolves. */
export const failure = async (call: Promise<unknown>): Promise<unknown> =>
  call.then(
    () => {
      throw new Error("The call succeeded");
    },
    (error: unknown) => error,
  );

export const collect = async <Item>(
  items: AsyncIterable<Item>,
): Promise<Item[]> => {
  const all: Item[] = [];
  for await (const item of items) all.push(item);
  return all;
};
