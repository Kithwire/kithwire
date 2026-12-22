import type { FrameDecodeError } from "../protocol/decode-server-frame";
import type { ClientFrame, ServerFrame } from "../protocol/frames";
import type { ConnectionState, Transport } from "../transport/types";

type FrameOf<K extends ClientFrame["type"]> = Extract<ClientFrame, { type: K }>;

/**
 * An in-memory Transport for tests that run the real `ChatClientImpl`: it
 * records every frame the client hands it, and `change`, `emit` and `hint`
 * play what a socket would report.
 */
export class StubTransport implements Transport {
  state: ConnectionState = "disconnected";
  frames: ClientFrame[] = [];
  private frameHandlers = new Set<(frame: ServerFrame) => void>();
  private stateHandlers = new Set<(state: ConnectionState) => void>();
  private hintHandlers = new Set<(channelId: string) => void>();
  private frameErrorHandlers = new Set<(error: FrameDecodeError) => void>();

  /** With `opensOnConnect`, `connect` reports "connected" at once. */
  constructor(private readonly opensOnConnect = false) {}

  connect() {
    if (this.opensOnConnect) this.change("connected");
  }
  disconnect() {
    this.change("disconnected");
  }
  /** Records every frame, but reports only those sent while connected as sent. */
  send(frame: ClientFrame) {
    this.frames.push(frame);
    return this.state === "connected";
  }
  onFrame(handler: (frame: ServerFrame) => void) {
    this.frameHandlers.add(handler);
    return () => {
      this.frameHandlers.delete(handler);
    };
  }
  onFrameError(handler: (error: FrameDecodeError) => void) {
    this.frameErrorHandlers.add(handler);
    return () => {
      this.frameErrorHandlers.delete(handler);
    };
  }
  onStateChange(handler: (state: ConnectionState) => void) {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }
  onRecoveryHint(handler: (channelId: string) => void) {
    this.hintHandlers.add(handler);
    return () => {
      this.hintHandlers.delete(handler);
    };
  }

  emit(frame: ServerFrame) {
    for (const handler of [...this.frameHandlers]) handler(frame);
  }
  /** Delivers a frame as the wire carries it (string ids, extra fields). */
  emitWire(frame: Record<string, unknown>) {
    this.emit(frame as unknown as ServerFrame);
  }
  failFrame(error: FrameDecodeError) {
    for (const handler of [...this.frameErrorHandlers]) handler(error);
  }
  change(state: ConnectionState) {
    this.state = state;
    for (const handler of [...this.stateHandlers]) handler(state);
  }
  hint(channelId: string) {
    for (const handler of [...this.hintHandlers]) handler(channelId);
  }
  /** A 1011 sync hint for the channel followed by an automatic reconnect. */
  recover(channelId: string) {
    this.hint(channelId);
    this.change("reconnecting");
    this.change("connected");
  }
  sent<K extends ClientFrame["type"]>(type: K): FrameOf<K>[] {
    return this.frames.filter(
      (frame): frame is FrameOf<K> => frame.type === type,
    );
  }
}
