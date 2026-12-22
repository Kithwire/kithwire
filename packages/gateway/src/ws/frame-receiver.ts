import { type ClientFrame, ErrorCodes } from "@kithwire/chat-core";
import { Cause, Effect } from "effect";
import { type FrameResult, Metrics } from "../observability/metrics";
import { type Connection, SESSION_REVOKED } from "./connection";
import { decodeFrame } from "./frame-decoder";
import { makeFrameDispatcher } from "./frame-dispatcher";
import { isOrderedFrame, OrderedFrames } from "./ordered-frames";
import {
  errorFrame,
  internalErrorFrame,
  type ProtocolError,
  refOf,
} from "./protocol-errors";
import { logSessionClose } from "./session-close";

// Handles one frame of raw socket text.
export type FrameReceiver = (raw: string) => Effect.Effect<void>;

const logRefusal = (error: ProtocolError) =>
  Effect.logWarning("rejected").pipe(
    Effect.annotateLogs({ code: error.code, reason: error.message }),
    Effect.andThen(
      error._tag === "AuthenticationFailed"
        ? logSessionClose("frame", SESSION_REVOKED)
        : Effect.void,
    ),
  );

// A defect is logged with its cause and answered with 5000.
const replyToDefect = (
  connection: Connection,
  handler: string,
  ref: string | undefined,
  defect: unknown,
) =>
  Effect.logError("frame handler failed", Cause.die(defect)).pipe(
    Effect.annotateLogs({ handler }),
    Effect.andThen(connection.send(internalErrorFrame(ref))),
  );

// Counts how a decoded frame ended (kithwire_ws_frames_total) and answers its
// defects; refusals stay failures for the receiver to answer.
const recorded =
  (metrics: Metrics["Service"], connection: Connection, frame: ClientFrame) =>
  (handled: Effect.Effect<void, ProtocolError>) => {
    const count = (result: FrameResult) =>
      Effect.sync(() => metrics.countFrame(frame.type, result));
    return handled.pipe(
      Effect.tap(() => count("ok")),
      Effect.tapError((error) =>
        logRefusal(error).pipe(Effect.andThen(count(error.code))),
      ),
      Effect.catchDefect((defect) =>
        count(ErrorCodes.INTERNAL_ERROR).pipe(
          Effect.andThen(
            replyToDefect(connection, frame.type, refOf(frame), defect),
          ),
        ),
      ),
    );
  };

// Raw socket text in, at most one reply out: decode, dispatch to the frame's
// handler, and turn what goes wrong into an error frame. A refusal answers
// with the error's own code; anything unexpected is logged with its cause and
// answers 5000.
export const makeFrameReceiver = Effect.gen(function* () {
  const dispatch = yield* makeFrameDispatcher;
  const metrics = yield* Metrics;
  const countInvalid = (result: FrameResult) =>
    Effect.sync(() => metrics.countFrame("invalid", result));

  const handle = Effect.fnUntraced(
    function* (
      connection: Connection,
      ordered: () => OrderedFrames,
      raw: string,
    ) {
      const frame = yield* decodeFrame(raw).pipe(
        Effect.tapError((error) => countInvalid(error.code)),
      );
      const handled = dispatch(connection, frame).pipe(
        recorded(metrics, connection, frame),
      );
      yield* isOrderedFrame(frame) ? ordered().run(frame, handled) : handled;
    },
    (self, connection) =>
      self.pipe(
        Effect.catch((error: ProtocolError) =>
          connection.send(errorFrame(error)),
        ),
        Effect.catchDefect((defect) =>
          countInvalid(ErrorCodes.INTERNAL_ERROR).pipe(
            Effect.andThen(
              replyToDefect(connection, "decode", undefined, defect),
            ),
          ),
        ),
        Effect.annotateLogs({
          connId: connection.id,
          userId: connection.userId,
          applicationId: connection.principal.applicationId,
        }),
      ),
  );

  // The receiver of one connection.
  const open = (connection: Connection) =>
    Effect.sync(() => {
      let queue: OrderedFrames | undefined;
      const ordered = () =>
        (queue ??= new OrderedFrames((kind) =>
          metrics.streamIngressCoalesced.inc({ kind }),
        ));
      return (raw: string) => handle(connection, ordered, raw);
    });

  return { open };
});
