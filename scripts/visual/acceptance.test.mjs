import assert from "node:assert/strict";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assess, template } from "./acceptance.mjs";

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "kithwire-review-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "review.txt"), "measurements");
  const run = {
    ...template(),
    reviewer: "QA",
    revision: "test",
    sourceDigest: "test",
    date: "2026-12-20",
  };
  for (const row of run.rows)
    Object.assign(row, {
      status: "PASS",
      profile: "compact",
      observed: "within bounds",
      evidence: ["review.txt"],
    });
  return { run, directory, check: () => assess(run, directory) };
}

test("a new review and missing results block release", (t) => {
  const { run, check, directory } = fixture(t);
  assert.equal(assess(template(), directory).decision, "HOLD");
  assert.equal(check().decision, "PASS");
  run.rows.pop();
  assert.equal(check().counts.NOT_RUN, 1);
  assert.equal(check().decision, "HOLD");
});
test("unknown, duplicate and stale checks are rejected", (t) => {
  const { run, check } = fixture(t);
  run.rows.push(run.rows[0]);
  assert.throws(check, /duplicate/);
  run.rows.pop();
  run.rows[0].status = "GOOD";
  assert.throws(check, /Unknown status/);
  run.rows[0].check = "unknown";
  assert.throws(check, /Unexpected/);
  run.matrix = "old";
  assert.throws(check, /Matrix changed/);
});
test("incomplete work holds and exclusions need a reason and reviewer", (t) => {
  const { run, check } = fixture(t);
  for (const status of ["PARTIAL", "BLOCKED", "FAIL", "NOT_RUN"]) {
    run.rows[0].status = status;
    assert.equal(check().decision, "HOLD");
  }
  const row = run.rows[0];
  row.status = "NA";
  assert.throws(check, /reviewer/);
  row.reviewer = "QA";
  row.observed = "";
  assert.throws(check, /observation/);
  row.observed = "This host does not provide this action";
  assert.equal(check().decision, "PASS");
});
test("evidence stays inside the run and cannot be missing or empty", (t) => {
  const { run, check, directory } = fixture(t);
  writeFileSync(join(directory, "empty"), "");
  symlinkSync(import.meta.filename, join(directory, "outside"));
  for (const path of [
    "missing",
    "empty",
    "../review.txt",
    "outside",
    import.meta.filename,
    ".",
  ]) {
    run.rows[0].evidence = [path];
    assert.throws(check);
  }
  run.rows[0].evidence = [];
  assert.throws(check, /evidence/);
});
test("blockers always hold and cosmetic notes require disposition", (t) => {
  const { run, check } = fixture(t);
  const issue = {
    id: "A",
    severity: "P3",
    owner: "QA",
    steps: "Open",
    observed: "color",
    expected: "neutral",
    retest: "reopen",
    checks: ["web-hooks/theme"],
    evidence: ["review.txt"],
  };
  run.findings.push(issue);
  assert.equal(check().decision, "HOLD");
  issue.disposition = "QA accepted";
  assert.equal(check().decision, "PASS");
  for (const severity of ["P0", "P1", "P2"]) {
    issue.severity = severity;
    assert.equal(check().decision, "HOLD");
  }
});
