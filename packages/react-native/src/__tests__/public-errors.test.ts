import * as core from "@kithwire/chat-core";
import { describe, expect, it } from "vitest";
import * as sdk from "../index";

describe("the package root", () => {
  it("exports every error class the client rejects with, the same class core exports", () => {
    const exported: Record<string, unknown> = sdk;
    const errors = Object.entries(core).filter(
      ([, value]) =>
        typeof value === "function" && value.prototype instanceof Error,
    );
    expect(errors.map(([name]) => name)).toContain("HttpResponseError");
    for (const [name, error] of errors)
      expect(exported[name], name).toBe(error);
  });

  it("exports the helper a host's logout removes a user's stored sends with", () => {
    expect(sdk.clearStoredSends).toBe(core.clearStoredSends);
  });
});
