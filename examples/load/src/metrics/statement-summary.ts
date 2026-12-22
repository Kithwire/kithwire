import type { StatementSample } from "./postgres-probe";

const TOP_STATEMENTS = 12;
const QUERY_TEXT_MAX = 200;

export interface StatementRow {
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  rows: number;
}

export interface StatementSummary {
  calls: number;
  totalMs: number;
  /** The statements with the most execution time, largest first. */
  top: StatementRow[];
}

/** LISTEN/UNLISTEN name a channel each, so pg_stat_statements keeps one entry per channel; count them as one. */
const normalize = (query: string) =>
  query
    .replace(/\s+/g, " ")
    .replace(/"(msg|membership)_[0-9a-f-]+"/g, '"$1_<channel>"')
    .slice(0, QUERY_TEXT_MAX);

function merge(rows: StatementRow[]): StatementRow[] {
  const byQuery = new Map<string, StatementRow>();
  for (const row of rows) {
    const seen = byQuery.get(row.query);
    if (!seen) byQuery.set(row.query, { ...row });
    else {
      seen.calls += row.calls;
      seen.totalMs += row.totalMs;
      seen.rows += row.rows;
      seen.meanMs = seen.totalMs / seen.calls;
    }
  }
  return [...byQuery.values()];
}

/** What pg_stat_statements recorded between two samples. */
export function summarizeStatements(
  before: Record<string, StatementSample>,
  after: Record<string, StatementSample>,
  queries: ReadonlyMap<string, string>,
): StatementSummary {
  const rows: StatementRow[] = [];
  for (const [id, sample] of Object.entries(after)) {
    const earlier = before[id] ?? { calls: 0, totalMs: 0, rows: 0 };
    const calls = sample.calls - earlier.calls;
    if (calls <= 0) continue;
    const totalMs = sample.totalMs - earlier.totalMs;
    rows.push({
      query: normalize(queries.get(id) ?? id),
      calls,
      totalMs,
      meanMs: totalMs / calls,
      rows: sample.rows - earlier.rows,
    });
  }
  const merged = merge(rows).sort((a, b) => b.totalMs - a.totalMs);
  return {
    calls: rows.reduce((sum, row) => sum + row.calls, 0),
    totalMs: rows.reduce((sum, row) => sum + row.totalMs, 0),
    top: merged.slice(0, TOP_STATEMENTS),
  };
}
