import { Effect, Layer } from "effect";
import { GatewayConfig } from "../../config";
import { OperatorRepository } from "../../db/operators";

// The command that prints an Operator's set-password link; `kithwire` is its
// name in the gateway image.
export const SET_PASSWORD_COMMAND = "operator:reset-password";

// At startup, when no Deployment owner exists and KITHWIRE_OWNER_EMAIL is set,
// that address becomes the owner, without a password. An existing owner makes
// that a no-op; gateways starting together serialize on an advisory lock, so
// exactly one creates the owner.
//
// No set-password link is made or logged here: a log line is read by whoever
// reads the log sink, and that link takes over the deployment. Startup only
// says, each time, that an owner still has no password and which command
// prints a link to the terminal of whoever runs it.
export const ownerBootstrapLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = (yield* GatewayConfig).console;
    if (!settings.enabled) return;
    const operators = yield* OperatorRepository;
    if (settings.ownerEmail !== undefined)
      yield* operators.bootstrapOwner(settings.ownerEmail);
    for (const email of yield* operators.ownersWithoutPassword())
      yield* Effect.logWarning(
        `Deployment owner ${email} has no password yet. Print a single-use set-password link with \`pnpm ${SET_PASSWORD_COMMAND} ${email}\` (in the gateway image: \`kithwire ${SET_PASSWORD_COMMAND} ${email}\`).`,
      );
  }),
);
