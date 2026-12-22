export const ErrorCodes = {
  BAD_REQUEST: 4000,
  AUTH_FAILED: 4001,
  NOT_PARTICIPANT: 4003,
  CHANNEL_NOT_FOUND: 4004,
  RATE_LIMIT_EXCEEDED: 4029,
  DUPLICATE_MESSAGE: 4090,
  INTERNAL_ERROR: 5000,
} as const;

export type ErrorCode = (typeof ErrorCodes)[keyof typeof ErrorCodes];
