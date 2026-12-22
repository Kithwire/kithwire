import assert from "node:assert/strict";
import test from "node:test";
import { waitForReadiness } from "../service-readiness.mjs";

test("a process exiting during a successful probe fails immediately", async () => {
  let alive = true;
  await assert.rejects(
    waitForReadiness({
      name: "Fixture",
      isAlive: () => alive,
      probe: async () => {
        alive = false;
      },
      timeoutMs: 1_000,
    }),
    { message: "Fixture exited before readiness" },
  );
});

test("the final deadline abort preserves the earlier completed probe failure", async (t) => {
  let clock = 1_000;
  t.mock.method(Date, "now", () => clock);
  let calls = 0;
  await assert.rejects(
    waitForReadiness({
      name: "Fixture",
      intervalMs: 0,
      timeoutMs: 40,
      probe: async (budget) => {
        if (++calls === 1) {
          clock++;
          throw new Error("Profile row missing");
        }
        clock += budget + 1;
        throw new DOMException("operation aborted", "TimeoutError");
      },
    }),
    { message: "Fixture readiness timed out: Profile row missing" },
  );
  assert.equal(calls, 2);
});

test("an abort without an earlier meaningful failure remains the diagnosis", async (t) => {
  let clock = 1_000;
  t.mock.method(Date, "now", () => clock);
  await assert.rejects(
    waitForReadiness({
      name: "Fixture",
      timeoutMs: 20,
      probe: async (budget) => {
        clock += budget + 1;
        throw new DOMException("operation aborted", "TimeoutError");
      },
    }),
    { message: "Fixture readiness timed out: operation aborted" },
  );
});
