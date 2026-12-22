import { AuthError } from "../client/auth-error";
import type { TokenSource } from "../client/session-tokens";
import {
  globalTimers,
  rethrowAsync,
  type TimerHandle,
  type Timers,
} from "../client/deps";
import { deliverIsolated } from "../pubsub/index";
import type { ClientFrame, ServerFrame } from "../protocol/frames";
import {
  decodeServerFrame,
  FrameDecodeError,
} from "../protocol/decode-server-frame";
import { ErrorCodes } from "../protocol/errors";
import {
  SYNC_RECOVERY_CLOSE_CODE,
  syncRecoveryChannel,
} from "../protocol/sync-recovery";
import {
  WS_PROTOCOL,
  WS_TOKEN_PROTOCOL_PREFIX,
} from "../protocol/websocket-protocols";
import type { Unsubscribe } from "../types/common";
import {
  type ConnectionEvent,
  nextConnectionState,
} from "../client/connection-state";
import {
  createWebSocket,
  type SocketFactory,
  type TransportSocket,
} from "./socket";
import type { ConnectionState, Transport } from "./types";

const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;

export interface WebSocketTransportDeps {
  createSocket: SocketFactory;
  timers: Timers;
  /** Receives exceptions thrown by frame handlers. */
  reportError(error: unknown): void;
  /** A uniform value in [0, 1]; scales each reconnect wait (full jitter). */
  random(): number;
}

// Works anywhere a WHATWG-style global `WebSocket` exists (browsers, React Native).
export class WebSocketTransport implements Transport {
  private readonly createSocket: SocketFactory;
  private readonly timers: Timers;
  private readonly reportError: (error: unknown) => void;
  private readonly random: () => number;
  private socket: TransportSocket | null = null;
  private generation = 0;
  private frameHandlers = new Set<(frame: ServerFrame) => void>();
  private frameErrorHandlers = new Set<(error: FrameDecodeError) => void>();
  private recoveryHandlers = new Set<(channelId: string) => void>();
  private stateHandlers = new Set<(state: ConnectionState) => void>();
  private reconnectTimer: TimerHandle | undefined;
  private reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
  private url = "";
  private token = "";
  private tokenProvider?: TokenSource;
  private authRejections = 0;
  state: ConnectionState = "disconnected";

  constructor(deps: Partial<WebSocketTransportDeps> = {}) {
    this.createSocket = deps.createSocket ?? createWebSocket;
    this.timers = deps.timers ?? globalTimers;
    this.reportError = deps.reportError ?? rethrowAsync;
    this.random = deps.random ?? Math.random;
  }

  connect(url: string, token: string, tokenProvider?: TokenSource): void {
    ++this.generation;
    this.url = url;
    this.token = token;
    this.tokenProvider = tokenProvider;
    this.authRejections = 0;
    this.reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
    this.clearReconnect();
    this.openSocket();
  }

  disconnect(): void {
    ++this.generation;
    this.clearReconnect();
    // Detached first, so the closing socket reports nothing afterwards.
    this.retireSocket(1000, "Client disconnect");
    this.apply("disconnect");
  }

  send(frame: ClientFrame): boolean {
    if (!this.socket || this.state !== "connected") return false;
    this.socket.send(JSON.stringify(frame));
    return true;
  }

  onFrame(handler: (frame: ServerFrame) => void): Unsubscribe {
    this.frameHandlers.add(handler);
    return () => {
      this.frameHandlers.delete(handler);
    };
  }

  onFrameError(handler: (error: FrameDecodeError) => void): Unsubscribe {
    this.frameErrorHandlers.add(handler);
    return () => {
      this.frameErrorHandlers.delete(handler);
    };
  }

  onStateChange(handler: (state: ConnectionState) => void): Unsubscribe {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  onRecoveryHint(handler: (channelId: string) => void): Unsubscribe {
    this.recoveryHandlers.add(handler);
    return () => {
      this.recoveryHandlers.delete(handler);
    };
  }

  private openSocket(): void {
    this.apply("connect");
    // A superseded socket must not deliver events twice.
    this.retireSocket();
    const socket = this.createSocket(this.url, [
      WS_PROTOCOL,
      `${WS_TOKEN_PROTOCOL_PREFIX}${this.token}`,
    ]);
    this.socket = socket;
    socket.attach({
      onOpen: () => {
        this.apply("open");
        this.reconnectDelay = INITIAL_RECONNECT_DELAY_MS;
      },
      onMessage: (data) => this.receive(data),
      onClose: (code, reason) => this.handleSocketClose(code, reason),
    });
  }

  private retireSocket(code?: number, reason?: string): void {
    if (!this.socket) return;
    this.socket.detach();
    this.socket.close(code, reason);
    this.socket = null;
  }

  private receive(data: unknown): void {
    const frame = decodeServerFrame(data);
    if (frame instanceof FrameDecodeError) {
      deliverIsolated(this.frameErrorHandlers, frame, this.reportError);
      return;
    }
    if (frame.type === "connection.established") this.authRejections = 0;
    if (frame.type === "error" && frame.code === ErrorCodes.AUTH_FAILED) {
      this.socket?.close(ErrorCodes.AUTH_FAILED, "session_revoked");
      return;
    }
    deliverIsolated(this.frameHandlers, frame, this.reportError);
  }

  private emitRecoveryHint(code: number, reason: string): void {
    if (code !== SYNC_RECOVERY_CLOSE_CODE) return;
    const recoveryChannel = syncRecoveryChannel(reason);
    if (!recoveryChannel) return;
    deliverIsolated(this.recoveryHandlers, recoveryChannel, this.reportError);
  }

  private handleSocketClose(code: number, reason: string): void {
    this.emitRecoveryHint(code, reason);
    if (code === ErrorCodes.AUTH_FAILED) {
      this.handleAuthRejection();
      return;
    }
    if (this.apply("drop") === "reconnecting") this.scheduleReconnect();
  }

  private handleAuthRejection(): void {
    this.clearReconnect();
    const provider = this.tokenProvider;
    if (!provider) {
      this.apply("authRejected");
      return;
    }
    if (++this.authRejections > 1) {
      // REST may have replaced this token or still be refreshing it.
      if (!provider.isHeld || provider.isHeld(this.token)) {
        this.apply("authRejected");
        return;
      }
      this.apply("refresh");
      this.refreshThenConnect(provider);
      return;
    }
    this.apply("refresh");
    this.refreshThenConnect(provider, this.token);
  }

  /**
   * Waits a uniformly random time up to a ceiling that starts at one second,
   * doubles and stops at 30 seconds (full jitter, docs/protocol.md), so
   * clients dropped together do not reconnect together.
   */
  private scheduleReconnect(): void {
    this.clearReconnect();
    const wait = Math.round(this.random() * this.reconnectDelay);
    this.reconnectTimer = this.timers.setTimeout(() => {
      this.reconnectDelay = Math.min(
        this.reconnectDelay * 2,
        MAX_RECONNECT_DELAY_MS,
      );
      if (this.tokenProvider) this.refreshThenConnect(this.tokenProvider);
      else this.openSocket();
    }, wait);
  }

  private refreshThenConnect(
    tokenProvider: TokenSource,
    rejected?: string,
  ): void {
    const generation = this.generation;
    tokenProvider(rejected)
      .then((token) => {
        if (generation !== this.generation) return;
        if (this.authRejections > 1) {
          // During a parallel REST refresh the provider holds no token.
          // Only a different value makes the second refusal stale.
          if (token === this.token) {
            this.apply("authRejected");
            return;
          }
          this.authRejections = 1;
        }
        this.token = token;
        this.openSocket();
      })
      .catch((error) => {
        if (generation !== this.generation) return;
        if (error instanceof AuthError) this.apply("authRejected");
        else this.scheduleReconnect();
      });
  }

  private clearReconnect(): void {
    this.timers.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  /** Every state change goes through the table (client/connection-state.ts). */
  private apply(event: ConnectionEvent): ConnectionState {
    const next = nextConnectionState(this.state, event);
    if (next !== this.state) {
      this.state = next;
      deliverIsolated(this.stateHandlers, next, this.reportError);
    }
    return next;
  }
}
