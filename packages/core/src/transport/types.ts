import type { TokenSource } from "../client/session-tokens";
import type { Unsubscribe } from "../types/common";
import type { FrameDecodeError } from "../protocol/decode-server-frame";
import type { ClientFrame, ServerFrame } from "../protocol/frames";

export type ConnectionState =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "unauthorized";

export interface Transport {
  connect(
    url: string,
    token: string,
    /**
     * The token for a reconnect; called with the token the gateway refused
     * (4001) when that one must be replaced. When it holds tokens
     * (`isHeld`), a second refusal of a token it has already replaced
     * reconnects with the replacement instead of ending the session.
     */
    tokenProvider?: TokenSource,
  ): void;
  disconnect(): void;
  /** False when the frame was not handed to an open connection (it is dropped). */
  send(frame: ClientFrame): boolean;
  onFrame(handler: (frame: ServerFrame) => void): Unsubscribe;
  /** Messages that are not a frame this client knows (see decodeServerFrame). */
  onFrameError(handler: (error: FrameDecodeError) => void): Unsubscribe;
  /** Transport-local recovery hint; never a server shutdown frame. */
  onRecoveryHint(handler: (channelId: string) => void): Unsubscribe;
  onStateChange(handler: (state: ConnectionState) => void): Unsubscribe;
  state: ConnectionState;
}
