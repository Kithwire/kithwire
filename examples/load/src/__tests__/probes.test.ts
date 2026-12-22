import { describe, expect, it } from "vitest";
import { parseBytes, parseDockerStats } from "../metrics/docker-probe";
import { summarizeStatements } from "../metrics/statement-summary";

describe("parseDockerStats", () => {
  it("reads CPU as cores and memory in bytes", () => {
    expect(
      parseDockerStats(
        "kithwire-load2-gw\t187.50%\t512MiB / 2GiB\nkithwire-load2-pg\t35%\t1.5GiB / 4GiB\n",
      ),
    ).toEqual({
      "kithwire-load2-gw": { cpuCores: 1.875, memoryBytes: 512 * 1024 ** 2 },
      "kithwire-load2-pg": { cpuCores: 0.35, memoryBytes: 1.5 * 1024 ** 3 },
    });
  });

  it("refuses output it cannot read", () => {
    expect(() => parseDockerStats("gw 10%")).toThrow(/docker stats/);
    expect(() => parseBytes("12 parsecs")).toThrow(/docker memory/);
  });
});

describe("summarizeStatements", () => {
  it("ranks statements by the execution time spent between two samples", () => {
    const before = {
      a: { calls: 10, totalMs: 5, rows: 10 },
      b: { calls: 1, totalMs: 1, rows: 1 },
    };
    const after = {
      a: { calls: 110, totalMs: 55, rows: 110 },
      b: { calls: 21, totalMs: 81, rows: 21 },
      c: { calls: 4, totalMs: 2, rows: 0 },
    };
    const queries = new Map([["b", "SELECT   *\n FROM messages"]]);
    const summary = summarizeStatements(before, after, queries);
    expect(summary.calls).toBe(124);
    expect(summary.totalMs).toBe(132);
    expect(summary.top.map((row) => row.query)).toEqual([
      "SELECT * FROM messages",
      "a",
      "c",
    ]);
    expect(summary.top[0]).toMatchObject({ calls: 20, meanMs: 4 });
  });

  it("counts the LISTENs of every channel as one statement", () => {
    const after = {
      l1: { calls: 1, totalMs: 1, rows: 0 },
      l2: { calls: 2, totalMs: 3, rows: 0 },
    };
    const queries = new Map([
      ["l1", 'LISTEN "msg_8f9a0e8c-1b2c-4d3e-9f00-112233445566"'],
      ["l2", 'LISTEN "msg_00000000-1b2c-4d3e-9f00-112233445566"'],
    ]);
    expect(summarizeStatements({}, after, queries).top).toEqual([
      {
        query: 'LISTEN "msg_<channel>"',
        calls: 3,
        totalMs: 4,
        meanMs: 4 / 3,
        rows: 0,
      },
    ]);
  });
});
