import type { ServerFrame } from "@kithwire/chat-core";
import { Effect, type Fiber } from "effect";
import { WebSocket, type RawData } from "ws";
import type { SessionPrincipal } from "../auth/policy";
import { type Connection, type EncodedFrame, encodeFrame } from "./connection";
import type { FrameReceiver } from "./frame-receiver";
import type { HeartbeatWebSocket } from "./heartbeat-web-socket";
import type { SocketRuntime } from "./socket-runtime";

export const MAX_FRAMES_IN_FLIGHT = 32;

export interface RecordServices {
  readonly runtime: SocketRuntime["Service"];
  unregister(connection: Connection): void;
  goodbye(connection: Connection): Effect.Effect<void>;
}

// The only per-connection owner after setup; no scope or captured Effect context.
export class ConnectionRecord implements Connection {
  readonly userId: string;
  registered = false;
  released = false;
  removeExpiry: (() => void) | undefined;
  private receiveFrame: FrameReceiver | undefined;
  private pending: string[] | undefined;
  private frames: Set<Fiber.Fiber<void>> | undefined;
  private active = 0;
  private draining = false;
  private presence: Fiber.Fiber<void> | undefined;

  constructor(
    readonly id: string,
    readonly principal: SessionPrincipal,
    private readonly socket: HeartbeatWebSocket,
    private readonly releaseSlot: () => void,
    private readonly services: RecordServices,
  ) {
    this.userId = principal.userId;
    socket.on("message", this.onMessage);
    socket.once("close", this.onClose);
  }

  send(frame: ServerFrame): Effect.Effect<void> {
    return this.sendEncoded(encodeFrame(frame));
  }

  sendEncoded({ text }: EncodedFrame): Effect.Effect<void> {
    return Effect.sync(() => {
      if (!this.released && this.socket.readyState === WebSocket.OPEN)
        this.socket.send(text);
    });
  }

  close(code: number, reason: string): Effect.Effect<void> {
    return Effect.sync(() => this.closeUnsafe(code, reason));
  }

  closeUnsafe(code: number, reason: string): void {
    if (this.socket.readyState === WebSocket.OPEN)
      this.socket.close(code, reason);
  }

  open(receive: FrameReceiver): void {
    if (this.released) return;
    this.receiveFrame = receive;
    this.drain();
  }

  announcePresence(effect: Effect.Effect<void>): void {
    if (this.released) return;
    const fiber = this.run(effect);
    this.presence = fiber;
    fiber.addObserver(() => {
      this.presence = undefined;
    });
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    this.releaseSlot();
    this.services.unregister(this);
    this.removeExpiry?.();
    this.removeExpiry = undefined;
    this.socket.off("message", this.onMessage);
    this.socket.off("close", this.onClose);
    this.pending = this.receiveFrame = undefined;
    for (const fiber of Array.from(this.frames ?? []).reverse())
      fiber.interruptUnsafe();
    this.frames = undefined;
    this.presence?.interruptUnsafe();
    this.presence = undefined;
    this.run(
      (this.registered ? this.services.goodbye(this) : Effect.void).pipe(
        Effect.ensuring(Effect.logInfo("WebSocket closed")),
        Effect.uninterruptible,
      ),
    );
  }

  private run(effect: Effect.Effect<void>): Fiber.Fiber<void> {
    return this.services.runtime.run(effect, {
      connId: this.id,
      userId: this.userId,
      applicationId: this.principal.applicationId,
    });
  }

  private readonly onClose = () => this.release();
  private readonly onMessage = (data: RawData) => {
    if (this.released) return;
    const text = Array.isArray(data)
      ? Buffer.concat(data).toString()
      : data instanceof ArrayBuffer
        ? Buffer.from(data).toString()
        : data.toString();
    if (
      this.receiveFrame &&
      this.active < MAX_FRAMES_IN_FLIGHT &&
      !this.pending?.length
    )
      this.start(text);
    else {
      (this.pending ??= []).push(text);
      // ws may finish emitting the current TCP chunk after pause().
      if (this.pending.length >= MAX_FRAMES_IN_FLIGHT) this.socket.pause();
    }
  };

  private start(text: string): void {
    this.active++;
    const fiber = this.run(this.receiveFrame!(text));
    (this.frames ??= new Set()).add(fiber);
    fiber.addObserver(() => {
      this.frames?.delete(fiber);
      if (this.frames?.size === 0) this.frames = undefined;
      this.active--;
      this.drain();
    });
  }

  private drain(): void {
    if (this.draining || this.released || !this.receiveFrame) return;
    this.draining = true;
    try {
      while (
        !this.released &&
        this.active < MAX_FRAMES_IN_FLIGHT &&
        this.pending?.length
      )
        this.start(this.pending.shift()!);
      if (!this.pending?.length) this.pending = undefined;
      if (!this.released && (this.pending?.length ?? 0) < MAX_FRAMES_IN_FLIGHT)
        this.socket.resume();
    } finally {
      this.draining = false;
    }
  }
}
