import { ErrorCodes } from "../protocol/errors";

export class AuthError extends Error {
  readonly code = ErrorCodes.AUTH_FAILED;
  readonly kind = "unauthorized";
  constructor(
    message = "Kithwire session authentication failed",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AuthError";
  }
}
