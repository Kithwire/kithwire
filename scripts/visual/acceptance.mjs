import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const source = readFileSync(new URL("./matrix.json", import.meta.url));
const matrix = JSON.parse(source);
const statuses = ["PASS", "FAIL", "PARTIAL", "BLOCKED", "NOT_RUN", "NA"];
const pairs = [
  ...matrix.chat.map((surface) => [surface, Object.keys(matrix.chatChecks)]),
  ...Object.entries(matrix.reviews),
].flatMap(([surface, checks]) => checks.map((check) => ({ surface, check })));
const key = (row) => row.surface + "/" + row.check;
const fingerprint = createHash("sha256").update(source).digest("hex");

export function template() {
  return {
    matrix: fingerprint,
    revision: "",
    sourceDigest: "",
    date: "",
    reviewer: "",
    rows: pairs.map((row) => ({
      ...row,
      status: "NOT_RUN",
      profile: "",
      observed: "",
      evidence: [],
    })),
    findings: [],
  };
}

function requireText(value, what) {
  if (typeof value !== "string" || !value.trim())
    throw Error("Missing " + what);
}

function verifyFiles(base, paths, what) {
  if (!Array.isArray(paths) || !paths.length)
    throw Error("Missing evidence for " + what);
  for (const path of paths) {
    requireText(path, "evidence path");
    if (isAbsolute(path) || path.split(/[\\/]/).includes(".."))
      throw Error("Unsafe path " + path);
    const file = realpathSync(resolve(base, path));
    const rel = relative(base, file);
    const stat = statSync(file);
    if (
      isAbsolute(rel) ||
      rel.startsWith(".." + sep) ||
      rel === ".." ||
      !stat.isFile() ||
      stat.size === 0
    )
      throw Error("Invalid evidence " + path);
  }
}

function validateRow(row, id, base) {
  if (!statuses.includes(row.status)) throw Error("Unknown status for " + id);

  if (row.status !== "NOT_RUN")
    requireText(row.observed, "observation for " + id);
  if (row.status === "NA")
    requireText(row.reviewer, "exclusion reviewer for " + id);
  if (["PASS", "FAIL", "PARTIAL"].includes(row.status)) {
    requireText(row.profile, "profile for " + id);
    verifyFiles(base, row.evidence, id);
  }
}
function assessFindings(findings, base, expected, failed, holds) {
  const ids = new Set();
  for (const finding of findings) {
    for (const field of [
      "id",
      "owner",
      "steps",
      "expected",
      "observed",
      "retest",
    ])
      requireText(finding[field], "finding " + field);
    const { id, severity, checks } = finding;
    if (ids.has(id) || !["P0", "P1", "P2", "P3"].includes(severity))
      throw Error("Invalid finding " + id);
    ids.add(id);
    if (
      !Array.isArray(checks) ||
      !checks.length ||
      checks.some((check) => !expected.has(check))
    )
      throw Error("Invalid checks for " + id);
    verifyFiles(base, finding.evidence, id);
    for (const check of checks) failed.delete(check);
    if (severity !== "P3" || !finding.disposition?.trim())
      holds.push(id + " " + severity);
  }
}
function countMissing(expected, seen, counts, holds) {
  for (const id of expected)
    if (!seen.has(id)) {
      counts.NOT_RUN++;
      holds.push(id + " missing");
    }
}
function validateRun(run, holds) {
  for (const field of ["revision", "sourceDigest", "date", "reviewer"])
    if (!run[field]?.trim()) holds.push("Missing " + field);
  if (!Array.isArray(run.rows) || !Array.isArray(run.findings))
    throw Error("Expected rows and findings arrays");
}
// This gate checks completeness and traceability. Visual judgment belongs to the reviewer.
export function assess(run, directory) {
  const base = realpathSync(directory);
  if (run.matrix !== fingerprint)
    throw Error("Matrix changed. Review the scope and start a new run.");
  const expected = new Set(pairs.map(key));
  const seen = new Set();
  const failed = new Set();
  const counts = Object.fromEntries(statuses.map((status) => [status, 0]));
  const holds = [];
  validateRun(run, holds);
  for (const row of run.rows) {
    const id = key(row);
    if (!expected.has(id) || seen.has(id))
      throw Error("Unexpected or duplicate check " + id);
    seen.add(id);
    validateRow(row, id, base);
    counts[row.status]++;
    if (row.status === "FAIL") failed.add(id);
    if (!["PASS", "NA"].includes(row.status)) holds.push(id + " " + row.status);
  }
  countMissing(expected, seen, counts, holds);
  assessFindings(run.findings, base, expected, failed, holds);
  for (const id of failed) holds.push("Missing finding for " + id);
  return {
    decision: holds.length ? "HOLD" : "PASS",
    checks: expected.size,
    counts,
    holds,
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const input = process.argv[2];
    if (!input) throw Error("Supply --init or the path to a run JSON file");
    if (input === "--init") console.log(JSON.stringify(template(), null, 2));
    else {
      const result = assess(
        JSON.parse(readFileSync(input, "utf8")),
        dirname(resolve(input)),
      );
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.decision === "PASS" ? 0 : 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
