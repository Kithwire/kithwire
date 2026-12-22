import {
  type ChatClient,
  ErrorCodes,
  type Message,
  ProtocolError,
  type SendMessageParams,
  TimeoutError,
} from "@kithwire/chat-core";

export interface SendRetryOptions {
  /** The first wait after a refused send; doubled for each further one. Default 1000. */
  baseDelayMs?: number;
  /** The longest single wait. Default 10 000. */
  maxDelayMs?: number;
  /**
   * How long after the adapter produced a Message it may still be retried.
   * Default 60 000: the gateway's per-user message bucket refills completely
   * within a minute.
   */
  deadlineMs?: number;
  /** Clock, in milliseconds; tests pass a fake one. */
  now?: () => number;
  /** In [0, 1): the jitter of each wait. */
  random?: () => number;
  /** Runs `callback` after `ms`; the returned function cancels it. */
  schedule?: (callback: () => void, ms: number) => () => void;
}

/** A Message the Agent produced that Kithwire did not store. `cause` is the last refusal. */
export class UndeliveredMessageError extends Error {
  override name = "UndeliveredMessageError";

  constructor(
    readonly channelId: string,
    /** Sending the same Message again with this id cannot store it twice. */
    readonly clientMsgId: string,
    readonly attempts: number,
    cause: unknown,
  ) {
    super(
      `Message ${clientMsgId} for channel ${channelId} was not delivered after ${attempts} attempt${attempts === 1 ? "" : "s"}`,
      { cause },
    );
  }
}

type Outgoing = SendMessageParams & { clientMsgId: string };

// The id is fixed before the first attempt, so every attempt carries it.
const outgoing = (params: SendMessageParams): Outgoing => ({
  ...params,
  clientMsgId: params.clientMsgId || crypto.randomUUID(),
});

// Worth repeating: the gateway's rate limit (nothing was stored), and a send it
// did not acknowledge in time (it may have been stored; the repeat finds out).
const isRetryable = (error: unknown): boolean =>
  (error instanceof ProtocolError &&
    error.code === ErrorCodes.RATE_LIMIT_EXCEEDED) ||
  (error instanceof TimeoutError && error.operation === "message");

const afterTimeout = (callback: () => void, ms: number) => {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
};

/**
 * Sends the Agent's Messages so that a rate limit delays a reply instead of
 * dropping it.
 *
 * The gateway allows a user 30 Messages a minute across all its channels, and
 * an Agent in several conversations spends that quickly. A refused send is
 * repeated with capped exponential backoff and jitter until `deadlineMs` after
 * the Message was produced. Every attempt carries the same `clientMsgId`: the
 * gateway stores a Message once per channel, sender and `client_msg_id`, and
 * answers a repeat of a stored one with 4090 and the stored row, which the
 * client resolves like an acknowledgement.
 *
 * Messages of one channel are sent in the order they were handed over, one at
 * a time, so a retried reply is never overtaken by the next one.
 */
export class MessageSender {
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly deadlineMs: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly schedule: (callback: () => void, ms: number) => () => void;
  private readonly tails = new Map<string, Promise<void>>();
  private readonly abandonWaits = new Set<() => void>();
  private disposed = false;

  constructor(
    private readonly client: Pick<ChatClient, "sendMessage">,
    options: SendRetryOptions = {},
  ) {
    this.baseDelayMs = options.baseDelayMs ?? 1000;
    this.maxDelayMs = options.maxDelayMs ?? 10_000;
    this.deadlineMs = options.deadlineMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
    this.schedule = options.schedule ?? afterTimeout;
  }

  /** Resolves with the stored Message; rejects with UndeliveredMessageError. */
  send(channelId: string, params: SendMessageParams): Promise<Message> {
    const message = outgoing(params);
    return this.inTurn(channelId, (deadline) =>
      this.deliver(channelId, message, deadline),
    );
  }

  /**
   * Sends the parts of one reply back to back: nothing else handed over for
   * the channel comes between them, and the parts after one that stays
   * undelivered are not sent. Rejects with that part's UndeliveredMessageError.
   */
  sendInOrder(
    channelId: string,
    parts: readonly SendMessageParams[],
  ): Promise<Message[]> {
    const messages = parts.map(outgoing);
    return this.inTurn(channelId, async (deadline) => {
      const stored: Message[] = [];
      for (const message of messages)
        stored.push(await this.deliver(channelId, message, deadline));
      return stored;
    });
  }

  /** Runs `job` after everything handed over for the channel before it. */
  private inTurn<Result>(
    channelId: string,
    job: (deadline: number) => Promise<Result>,
  ): Promise<Result> {
    const deadline = this.now() + this.deadlineMs;
    const previous = this.tails.get(channelId) ?? Promise.resolve();
    const done = previous.then(() => job(deadline));
    const tail = done.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(channelId, tail);
    void tail.then(() => {
      if (this.tails.get(channelId) === tail) this.tails.delete(channelId);
    });
    return done;
  }

  /** Channels with a Message still waiting or in flight. */
  get busyChannels(): number {
    return this.tails.size;
  }

  /** Stops every wait; Messages still unsent reject as undelivered. */
  dispose(): void {
    this.disposed = true;
    for (const abandon of [...this.abandonWaits]) abandon();
  }

  private async deliver(
    channelId: string,
    message: Outgoing,
    deadline: number,
  ): Promise<Message> {
    let attempts = 0;
    try {
      for (;;) {
        if (this.disposed) throw new Error("The adapter was disposed");
        attempts++;
        try {
          return await this.client.sendMessage(channelId, message).promise;
        } catch (error) {
          const remaining = deadline - this.now();
          if (!isRetryable(error) || remaining <= 0) throw error;
          await this.wait(Math.min(remaining, this.backoff(attempts - 1)));
        }
      }
    } catch (error) {
      throw new UndeliveredMessageError(
        channelId,
        message.clientMsgId,
        attempts,
        error,
      );
    }
  }

  /** Half of the capped exponential step, plus a random share of the other half. */
  private backoff(retried: number): number {
    const step = Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** retried);
    return step / 2 + (this.random() * step) / 2;
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const abandon = () => {
        this.abandonWaits.delete(abandon);
        cancel();
        reject(new Error("The adapter was disposed"));
      };
      const cancel = this.schedule(() => {
        this.abandonWaits.delete(abandon);
        resolve();
      }, ms);
      this.abandonWaits.add(abandon);
    });
  }
}
