import { Cause, Effect } from "effect";
import { logFailureCause } from "../observability/failure-cause";
import type { AdmissionRefusal, Metrics } from "../observability/metrics";
import type { ConnectionRecord } from "./connection-record";
import { connectionAnnotations } from "./connection-registration";
import type { PendingUpgrade } from "./connection-setup";

// Exists only until setup exits; transfers its slot to the record on upgrade.
export class SetupAttempt {
  record: ConnectionRecord | undefined;
  giveSlot: (() => void) | undefined;
  complete = false;

  constructor(
    readonly request: PendingUpgrade,
    private readonly metrics: Metrics["Service"],
  ) {}

  refused(reason: AdmissionRefusal, status = 503): Effect.Effect<void> {
    return Effect.sync(() => {
      this.metrics.countRefusedAdmission(reason);
      this.request.refuse(status, status === 503);
    });
  }

  timedOut(): Effect.Effect<void> {
    return Effect.logWarning("WebSocket setup deadline expired").pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (this.record)
            this.record.closeUnsafe(1011, "Connection setup timed out");
          else this.request.refuse(503, true);
        }),
      ),
    );
  }

  failed(defect: unknown): Effect.Effect<void> {
    return logFailureCause(
      "Connection setup failed",
      Cause.die(defect),
      "Error",
    ).pipe(
      Effect.annotateLogs(
        this.record ? connectionAnnotations(this.record) : {},
      ),
      Effect.andThen(
        Effect.sync(() => {
          if (this.record)
            this.record.closeUnsafe(1011, "Failed to load memberships");
          else this.request.refuse(500);
        }),
      ),
    );
  }

  release(): void {
    if (this.complete) return;
    if (this.record) {
      this.record.closeUnsafe(1000, "");
      this.record.release();
    } else this.giveSlot?.();
  }
}
