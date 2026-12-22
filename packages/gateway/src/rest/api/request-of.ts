import type { HttpApiEndpoint } from "effect/http-api";

// The decoded request a handler of `Name` in `Group` receives, for handlers
// written as functions of their own.
export type RequestOf<
  Group extends {
    readonly endpoints: Record<string, HttpApiEndpoint.Constraint>;
  },
  Name extends keyof Group["endpoints"],
> = HttpApiEndpoint.Request<Group["endpoints"][Name]>;
