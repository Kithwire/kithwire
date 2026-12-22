import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { applyVectorAction } from "../collection/vector-actions";
import type { Message } from "../types/message";

const fixtures = JSON.parse(
  readFileSync(
    new URL("../../conformance/fixtures.json", import.meta.url),
    "utf8",
  ),
);

it("replays every shared reducer vector the native ports replay", () => {
  for (const vector of fixtures.reducers) {
    const output = applyVectorAction(vector.initial, vector.action).map(
      ({ createdAt: _createdAt, updatedAt: _updatedAt, ...message }: Message) =>
        message,
    );
    expect(output, vector.name).toEqual(vector.expected);
  }
});
