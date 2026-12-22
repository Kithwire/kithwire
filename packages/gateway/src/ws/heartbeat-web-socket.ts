import type { Socket } from "node:net";
import {
  decodeServerFrame,
  FrameDecodeError,
  type StreamKind,
} from "@kithwire/chat-core";
import { Metrics } from "../observability/metrics";
import { makeHeartbeatSchedule } from "./heartbeat-schedule";
import { StreamWriteQueue } from "./stream-write-queue";
import { Context, Effect, Latch, Layer } from "effect";
import { WebSocket } from "ws";

interface PendingWrite {
  readonly kind: "data" | "ping";
  readonly data: any;
  readonly options: any;
  readonly callback: ((error?: Error) => void) | undefined;
}

// The record transport: heartbeat liveness, batched writes and pressured Stream coalescing.
export class HeartbeatWebSocket extends WebSocket {
  private answeredLastPing = true;
  private bytesReadAtLastPing = 0;
  private corked = false;
  private pending: StreamWriteQueue<PendingWrite> | undefined;

  // The server constructs sockets with (null, undefined, options), which the
  // client-side constructor types do not allow.
  constructor(...args: Array<any>) {
    super(...(args as ConstructorParameters<typeof WebSocket>));
    this.on("pong", () => {
      this.answeredLastPing = true;
    });
    // A closing socket still parses incoming frames; keep protocol errors handled.
    this.on("error", () => {});
  }

  // `ws` keeps the TCP socket it was handed (setSocket, ws/lib/websocket.js)
  // in `_socket`, which its types do not declare; set while the socket is
  // open. test/socket-corking.test.ts fails if `ws` stops keeping it there.
  private get tcp(): Socket {
    return (this as unknown as { readonly _socket: Socket })._socket;
  }

  // Whether the client showed it is alive since the previous ping: it
  // answered it, or sent anything at all (a pong can wait unparsed behind
  // frames), or the gateway is not reading the socket, so it could not have
  // seen a pong. The gateway stops reading while every frame slot of the
  // connection is taken, and reads again as soon as its frames
  // make progress, so this does not keep a dead client for long.
  private heardSinceLastPing(): boolean {
    return (
      this.answeredLastPing ||
      this.tcp.bytesRead > this.bytesReadAtLastPing ||
      this.tcp.isPaused()
    );
  }

  // Terminates the socket when the client was not heard from since the
  // previous ping, and pings it otherwise.
  pingOrTerminate(): void {
    if (!this.heardSinceLastPing()) {
      this.terminate();
      return;
    }
    this.answeredLastPing = false;
    this.bytesReadAtLastPing = this.tcp.bytesRead;
    this.ping();
  }

  // Frames sent in one tick leave in one write: the first send corks the TCP
  // socket and a microtask uncorks it when the synchronous run that sent them
  // ends (an Effect scheduler batch, or the I/O callback that resumed the
  // sending fibers), before any I/O; Node's http corks its sockets the same
  // way. No timer is involved, so nothing waits on time. Order is the
  // stream's; a close flushes first, as `end()` uncorks; a terminate drops
  // what this tick sent, as it drops any unflushed write.
  override send(data: any, options?: any, cb?: any): void {
    if (
      this.readyState === WebSocket.OPEN &&
      (this.tcp.writableNeedDrain || this.pending?.size)
    ) {
      this.enqueueWrite("data", data, options, cb);
      return;
    }
    this.corkUntilTickEnds();
    super.send(data, options, cb);
  }

  override ping(data?: any, mask?: any, cb?: any): void {
    if (
      this.readyState === WebSocket.OPEN &&
      (this.tcp.writableNeedDrain || this.pending?.size)
    ) {
      this.enqueueWrite("ping", data, mask, cb);
      return;
    }
    this.corkUntilTickEnds();
    super.ping(data, mask, cb);
  }

  protected countCoalesced(_kind: StreamKind): void {}

  private enqueueWrite(
    kind: PendingWrite["kind"],
    data: any,
    options: any,
    cb: any,
  ) {
    if (!this.pending) {
      this.pending = new StreamWriteQueue((kind) => this.countCoalesced(kind));
      this.tcp.on("drain", this.drainWrites);
      this.once("close", () => {
        this.tcp.off("drain", this.drainWrites);
        while (this.pending?.size)
          this.pending
            .shift()
            ?.callback?.(new Error("WebSocket closed before write"));
        this.pending = undefined;
      });
    }
    // ConnectionRecord hands ws wire text, not EncodedFrame.
    // Decode only on the pressured path; arbitrary ws data remains FIFO.
    const frame = kind === "data" ? decodeServerFrame(data) : undefined;
    const superseded = this.pending.enqueue(
      {
        kind,
        data,
        options: typeof options === "function" ? undefined : options,
        callback: typeof options === "function" ? options : cb,
      },
      frame instanceof FrameDecodeError ? undefined : frame,
    );
    superseded?.callback?.();
  }

  private readonly drainWrites = () => {
    while (
      this.pending?.size &&
      !this.tcp.writableNeedDrain &&
      this.readyState === WebSocket.OPEN
    ) {
      const write = this.pending.shift()!;
      this.corkUntilTickEnds();
      this.flushWrite(write);
    }
  };

  override close(code?: number, data?: string | Buffer): void {
    // ws.close queues its control frame after existing writes. Preserve that
    // contract for writes retained here, including persisted messages.
    while (this.pending?.size && this.readyState === WebSocket.OPEN) {
      const write = this.pending.shift()!;
      this.flushWrite(write);
    }
    super.close(code, data);
  }

  private flushWrite(write: PendingWrite) {
    if (write.kind === "ping")
      super.ping(write.data, write.options, write.callback);
    else super.send(write.data, write.options, write.callback);
  }

  private corkUntilTickEnds() {
    if (this.corked || this.readyState !== WebSocket.OPEN) return;
    const socket = this.tcp;
    this.corked = true;
    socket.cork();
    queueMicrotask(() => {
      this.corked = false;
      socket.uncork();
    });
  }
}

// The upgrade handler creates sockets; setup registers them until close.
export class HeartbeatSockets extends Context.Service<
  HeartbeatSockets,
  {
    readonly WebSocket: typeof HeartbeatWebSocket;
    addUnsafe(socket: HeartbeatWebSocket): () => void;
    // Waits for and judges one slice. Repeated by the transport's scoped
    // fiber; an unheard socket ends through its normal close path.
    readonly ping: Effect.Effect<void>;
    readonly terminateAll: Effect.Effect<void>;
    readonly awaitClosed: Effect.Effect<void>;
  }
>()("@kithwire/gateway/ws/HeartbeatSockets") {
  static readonly layer = (pingIntervalMs: number) =>
    Layer.effect(
      HeartbeatSockets,
      Effect.gen(function* () {
        const metrics = yield* Metrics;
        const open = new Set<HeartbeatWebSocket>();
        const closed = yield* Latch.make(true);
        const heartbeat = yield* makeHeartbeatSchedule<HeartbeatWebSocket>(
          pingIntervalMs,
          (client) => {
            if (client.readyState === WebSocket.OPEN) client.pingOrTerminate();
          },
        );

        const addUnsafe = (socket: HeartbeatWebSocket) => {
          open.add(socket);
          closed.closeUnsafe();
          const remove = heartbeat.add(socket);
          return () => {
            open.delete(socket);
            remove();
            if (open.size === 0) closed.openUnsafe();
          };
        };
        class MeteredWebSocket extends HeartbeatWebSocket {
          protected override countCoalesced(kind: StreamKind) {
            metrics.streamEgressCoalesced.inc({ kind });
          }
        }
        const terminateAll = Effect.sync(() => {
          for (const client of open) client.terminate();
        });

        return HeartbeatSockets.of({
          WebSocket: MeteredWebSocket,
          addUnsafe,
          ping: heartbeat.tick,
          terminateAll,
          awaitClosed: closed.await,
        });
      }),
    );
}
