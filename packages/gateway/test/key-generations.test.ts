import { expect, it } from "vitest";
import {
  KeyGenerations,
  KEY_GENERATION_CAPACITY,
} from "../src/auth/key-generations";

it("caps invalidation state by fencing outstanding reads and starts a new epoch", () => {
  const generations = new KeyGenerations();
  const old = generations.capture("live");
  for (let n = 0; n < KEY_GENERATION_CAPACITY; n++)
    generations.invalidate(`key-${n}`);
  expect(old()).toBe(true);
  generations.invalidate("overflow");
  expect(old()).toBe(false);
  const fresh = generations.capture("live");
  generations.invalidate("other");
  expect(fresh()).toBe(true);
  generations.invalidate("live");
  expect(fresh()).toBe(false);
  const cleared = generations.capture("live");
  generations.clear();
  expect(cleared()).toBe(false);
});
