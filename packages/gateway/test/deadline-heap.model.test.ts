import { fuzzParameters, fuzzTimeout } from "@kithwire/chat-core/testing";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Deadline, DeadlineHeap } from "../src/ws/deadline-heap";

type Step =
  | { readonly kind: "add"; readonly at: number }
  | { readonly kind: "remove"; readonly pick: number }
  | { readonly kind: "takeDue"; readonly now: number };

const step: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("add" as const),
    at: fc.integer({ min: 0, max: 50 }),
  }),
  fc.record({ kind: fc.constant("remove" as const), pick: fc.nat() }),
  fc.record({
    kind: fc.constant("takeDue" as const),
    now: fc.integer({ min: 0, max: 50 }),
  }),
);

// The heap beside its model: every entry ever added, and which are still in.
const makeRun = () => {
  const heap = new DeadlineHeap<number>();
  const added: Array<Deadline<number>> = [];
  const live = new Set<Deadline<number>>();

  const takeDue = (now: number) => {
    const due = [...live].filter((entry) => entry.at <= now);
    for (const entry of due) live.delete(entry);
    const taken = heap.takeDue(now);
    expect(taken.map((value) => added[value]?.at)).toEqual(
      due.map((entry) => entry.at).sort((a, b) => a - b),
    );
    expect(new Set(taken)).toEqual(new Set(due.map((entry) => entry.value)));
  };

  const apply = (s: Step) => {
    if (s.kind === "add") {
      const entry = heap.add(s.at, added.length);
      added.push(entry);
      live.add(entry);
    } else if (s.kind === "remove") {
      const entry = added[s.pick % Math.max(1, added.length)];
      if (entry) heap.remove(entry);
      if (entry) live.delete(entry);
    } else takeDue(s.now);
  };

  const check = () => {
    const times = [...live].map((entry) => entry.at);
    expect(heap.size).toBe(live.size);
    expect(heap.earliest()?.at).toBe(
      times.length === 0 ? undefined : Math.min(...times),
    );
  };

  return { apply, check };
};

describe("DeadlineHeap", () => {
  it(
    "takes out exactly the deadlines that are due, earliest first, whatever was added and removed before",
    () => {
      fc.assert(
        fc.property(fc.array(step, { maxLength: 60 }), (steps) => {
          const run = makeRun();
          for (const s of steps) {
            run.apply(s);
            run.check();
          }
        }),
        fuzzParameters(200),
      );
    },
    fuzzTimeout(),
  );
});
