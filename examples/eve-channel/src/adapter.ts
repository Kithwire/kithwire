import {
  type CardActionEvent,
  type ChatClient,
  MESSAGE_CONTENT_MAX,
  type Message,
  type SendMessageParams,
  STREAM_REASONING_MAX,
  STREAM_TEXT_MAX,
  type StreamKind,
  type Unsubscribe,
} from "@kithwire/chat-core";
import { agentInputMessage } from "./agent-input-card";
import { type StreamFrame, StreamFrameScheduler } from "./frame-scheduler";
import { MessageSender, UndeliveredMessageError } from "./message-sender";
import { KithwireToEve } from "./kithwire-to-eve";
import {
  finalMetadata,
  newTurn,
  type TurnState,
  upsertActivity,
} from "./turn-state";
import type {
  EveActionResult,
  EveActionsRequested,
  EveDispatcher,
  EveFailure,
  EveInputRequest,
  EveMessageCompleted,
  KithwireAdapterOptions,
} from "./types";
import { chunk, truncateHead } from "./text-cuts";

/**
 * Maps one Eve agent onto one Kithwire Agent participant.
 *
 * Eve → Kithwire: the `turnStarted` … `turnFailed` methods are called from the
 * channel's `events` handlers. Kithwire → Eve: `start()` subscribes to the client
 * and forwards human messages and Card Actions through the `EveDispatcher`.
 *
 * Address = Kithwire `channel_id`; one channel is one durable Eve session. Turn
 * state is process-local, like the Streams it drives.
 *
 * Every Message goes through `MessageSender`: a send the gateway rate-limits
 * is retried, and one that still fails is reported to `onError` as an
 * `UndeliveredMessageError` instead of failing the Eve turn.
 */
export class KithwireEveAdapter {
  private readonly persistReasoning: boolean;
  private readonly answersOverSocket: boolean;
  /** One Stream budget for the whole Agent: the gateway's bucket is per user. */
  private readonly frames: StreamFrameScheduler;
  /** Retries rate-limited Messages; one ordered queue per channel. */
  private readonly sender: MessageSender;
  private readonly kithwireToEve: KithwireToEve;
  private turns = new Map<string, TurnState>();

  constructor(
    private readonly client: ChatClient,
    dispatcher: EveDispatcher,
    options: KithwireAdapterOptions,
    private readonly onError: (context: string, error: unknown) => void = (
      context,
      error,
    ) => console.error(`[kithwire-eve] ${context}:`, error),
  ) {
    this.kithwireToEve = new KithwireToEve(
      client,
      dispatcher,
      options.agentUserId,
      onError,
    );
    this.persistReasoning = options.persistReasoning ?? false;
    this.answersOverSocket = options.answersOver !== "webhook";
    this.sender = new MessageSender(client, options.sendRetry);
    this.frames = new StreamFrameScheduler((frame) => this.sendFrame(frame), {
      coalesceMs: options.coalesceMs,
      framesPerSecond: options.framesPerSecond,
      endReserve: options.endReserve,
    });
  }

  // ── Kithwire → Eve ───────────────────────────────────────────────────────────

  start(): Unsubscribe {
    return this.kithwireToEve.start();
  }

  handleKithwireMessage(message: Message): Promise<void> {
    return this.kithwireToEve.handleKithwireMessage(message);
  }

  handleCardActioned(event: CardActionEvent): Promise<void> {
    return this.kithwireToEve.handleCardActioned(event);
  }

  // ── Eve → Kithwire ───────────────────────────────────────────────────────────

  turnStarted(channelId: string): void {
    this.discardTurn(channelId, "cancelled");
    this.turns.set(channelId, newTurn());
    this.client.startTyping(channelId);
  }

  messageAppended(channelId: string, delta: string): void {
    const turn = this.turn(channelId);
    turn.text += delta;
    this.pushSnapshot(
      channelId,
      turn,
      "text",
      truncateHead(turn.text, STREAM_TEXT_MAX),
    );
  }

  reasoningAppended(channelId: string, delta: string): void {
    const turn = this.turn(channelId);
    turn.reasoning += delta;
    this.pushSnapshot(
      channelId,
      turn,
      "reasoning",
      truncateHead(turn.reasoning, STREAM_REASONING_MAX),
    );
  }

  actionsRequested(channelId: string, data: EveActionsRequested): void {
    const turn = this.turn(channelId);
    for (const action of data.actions) {
      const label =
        data.presentation?.[action.callId]?.label ??
        action.toolName ??
        action.kind;
      upsertActivity(turn, action.callId, "running", label);
    }
    this.pushActivity(channelId, turn);
  }

  actionResult(channelId: string, data: EveActionResult): void {
    const turn = this.turn(channelId);
    const { callId, toolName } = data.result;
    upsertActivity(
      turn,
      callId,
      data.status === "completed" ? "done" : "error",
      data.presentation?.[callId]?.label ?? toolName,
    );
    this.pushActivity(channelId, turn);
  }

  async inputRequested(
    channelId: string,
    requests: readonly EveInputRequest[],
  ): Promise<void> {
    // Built first: a request that cannot become a card rejects before any is sent.
    const cards = requests.map((request) => ({
      requestId: request.requestId,
      message: agentInputMessage(request),
    }));
    await Promise.all(
      cards.map(async ({ requestId, message }) => {
        const sent = await this.deliver(channelId, message, "input request");
        // Over a webhook the answer may reach another replica, which reads
        // the request id from the card instead of from this process.
        if (sent && this.answersOverSocket)
          this.kithwireToEve.awaitAnswer(sent.id, { channelId, requestId });
      }),
    );
  }

  async messageCompleted(
    channelId: string,
    data: EveMessageCompleted,
  ): Promise<void> {
    const turn = this.turn(channelId);
    const isLast = data.finishReason !== "tool-calls";
    const { streamId, streamed } = turn;
    const carriesActivity = !isLast && turn.activity.length > 0;
    // Built before anything is awaited: a retried send can take a while, and
    // the turn moves on meanwhile.
    const messages = data.message
      ? this.replyMessages(turn, data.message, isLast)
      : [];
    // Same id as the Stream: the SDKs' dual-key dedup swaps the placeholder
    // for the reply's first Message in place.
    const [head] = messages;
    if (head) head.clientMsgId = streamId;

    // This block is done: later deltas belong to a fresh Stream and Message,
    // and a queued snapshot must not follow the Message and resurrect the
    // placeholder.
    this.frames.drop(channelId);
    turn.streamId = crypto.randomUUID();
    turn.streamed = false;
    turn.text = "";

    if (isLast) {
      turn.activity = [];
      turn.reasoning = "";
    }

    if (!head) {
      // Intentional silence (`<eve-empty-delivery/>`): clear the placeholder.
      if (streamed) this.client.endStream(channelId, streamId, "cancelled");
      return;
    }
    try {
      await this.sender.sendInOrder(channelId, messages);
    } catch (error) {
      this.onError(`reply not delivered to channel ${channelId}`, error);
      // Without its first Message, nothing will replace the placeholder.
      const headLost =
        error instanceof UndeliveredMessageError &&
        error.clientMsgId === streamId;
      if (streamed && headLost)
        this.client.endStream(channelId, streamId, "failed");
      return;
    }
    // The interim Message replaced the placeholder that showed the steps;
    // carry them over so they stay visible while the tools run.
    if (carriesActivity && this.turns.get(channelId) === turn) {
      this.pushActivity(channelId, turn);
    }
  }

  turnCompleted(channelId: string): void {
    this.discardTurn(channelId, "cancelled");
    this.client.stopTyping(channelId);
  }

  turnCancelled(channelId: string): void {
    this.discardTurn(channelId, "cancelled");
    this.client.stopTyping(channelId);
  }

  async turnFailed(channelId: string, failure: EveFailure): Promise<void> {
    // `turn.failed` is followed by `session.failed` with the same payload.
    const alreadyReported = this.turns.get(channelId)?.failed === true;
    this.discardTurn(channelId, "failed", true);
    this.client.stopTyping(channelId);
    if (alreadyReported) return;
    // The gateway accepts only text / file / custom from participants;
    // `system` is not a type a client may send. A text Message renders
    // everywhere, and `metadata.error` lets a product style it.
    await this.deliver(
      channelId,
      {
        content: `The agent hit an error and could not finish this reply (${failure.code}).`,
        metadata: { agent: true, error: { code: failure.code } },
      },
      "failure notice",
    );
  }

  /**
   * Drop timers and queued frames; call when the process is shutting down.
   * Messages still waiting for a retry are reported as undelivered.
   */
  dispose(): void {
    this.frames.dispose();
    this.sender.dispose();
    this.turns.clear();
  }

  // ── internals ─────────────────────────────────────────────────────────────

  /** The stored Message, or undefined once `onError` has the failure. */
  private async deliver(
    channelId: string,
    message: SendMessageParams,
    what: string,
  ): Promise<Message | undefined> {
    try {
      return await this.sender.send(channelId, message);
    } catch (error) {
      this.onError(`${what} not delivered to channel ${channelId}`, error);
      return undefined;
    }
  }

  /** One Message per MESSAGE_CONTENT_MAX of the reply; the last carries the turn's summary. */
  private replyMessages(
    turn: TurnState,
    reply: string,
    isLast: boolean,
  ): SendMessageParams[] {
    const chunks = chunk(reply, MESSAGE_CONTENT_MAX);
    return chunks.map((content, index) => ({
      content,
      metadata: finalMetadata(turn, {
        foldSummary: isLast && index === chunks.length - 1,
        persistReasoning: this.persistReasoning,
      }),
    }));
  }

  private sendFrame(frame: StreamFrame): void {
    if (frame.type === "end") {
      this.client.endStream(frame.channelId, frame.streamId, frame.status);
      return;
    }
    // A placeholder exists on the viewers' side only once a frame went out.
    const turn = this.turns.get(frame.channelId);
    if (turn && turn.streamId === frame.streamId) turn.streamed = true;
    this.client.streamMessage(
      frame.channelId,
      frame.streamId,
      frame.kind,
      frame.text,
    );
  }

  private pushSnapshot(
    channelId: string,
    turn: TurnState,
    kind: StreamKind,
    text: string,
  ): void {
    this.frames.update({ channelId, streamId: turn.streamId, kind, text });
  }

  /** Events can outlive a restart or arrive without `turn.started`; start lazily. */
  private turn(channelId: string): TurnState {
    let turn = this.turns.get(channelId);
    if (!turn || turn.failed) {
      turn = newTurn();
      this.turns.set(channelId, turn);
    }
    return turn;
  }

  private discardTurn(
    channelId: string,
    status: "cancelled" | "failed",
    keepFailedMarker = false,
  ): void {
    const turn = this.turns.get(channelId);
    if (turn) {
      // `end` drops queued snapshots for the Stream; one that never got a
      // frame out has no placeholder to clear, so only its queue is dropped.
      if (turn.streamed) {
        this.frames.end({ channelId, streamId: turn.streamId, status });
      } else {
        this.frames.drop(channelId);
      }
      turn.streamed = false;
    }
    if (keepFailedMarker) {
      const marker = turn ?? newTurn();
      marker.failed = true;
      this.turns.set(channelId, marker);
    } else {
      this.turns.delete(channelId);
    }
  }

  private pushActivity(channelId: string, turn: TurnState): void {
    this.pushSnapshot(
      channelId,
      turn,
      "activity",
      JSON.stringify(turn.activity),
    );
  }
}
