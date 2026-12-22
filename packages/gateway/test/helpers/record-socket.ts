import { WebSocket } from "ws";
import { HeartbeatWebSocket } from "../../src/ws/heartbeat-web-socket";

// Programmed transport seam; setup, repositories, registries and LISTEN are real.
export class RecordSocket extends HeartbeatWebSocket {
  readonly frames: Array<Record<string, unknown>> = [];
  readonly closes: Array<{ code: number; reason: string }> = [];
  paused = false;
  constructor() {
    super(null, undefined, {});
    Object.defineProperty(this, "readyState", {
      value: WebSocket.OPEN,
      writable: true,
    });
  }
  override send(data: string): void {
    this.frames.push(JSON.parse(data));
  }
  override pause(): void {
    this.paused = true;
  }
  override resume(): void {
    this.paused = false;
  }
  override close(code = 1000, reason: string | Buffer = ""): void {
    if (this.readyState !== WebSocket.OPEN) return;
    this.closes.push({ code, reason: reason.toString() });
    Object.defineProperty(this, "readyState", { value: WebSocket.CLOSING });
  }
  peerClose(): void {
    Object.defineProperty(this, "readyState", { value: WebSocket.CLOSED });
    this.emit("close", 1000, Buffer.alloc(0));
  }
}
