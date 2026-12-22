import pg from "pg";

export interface PostgresWaits {
  events: Record<string, number>;
  locks: Array<{
    tag: string;
    mode: string;
    waiting: number;
    blockers: number[];
  }>;
}

export interface StatementSample {
  calls: number;
  totalMs: number;
  rows: number;
}

/** pg_stat_activity and, when the extension is installed, pg_stat_statements of the gateway's database. */
export class PostgresProbe {
  /** Statement text by queryid, captured the first time each is seen. */
  readonly queries = new Map<string, string>();

  private constructor(
    private readonly client: pg.Client,
    readonly hasStatements: boolean,
  ) {}

  static async connect(url: string): Promise<PostgresProbe> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    const extension = await client.query(
      "SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'",
    );
    return new PostgresProbe(client, extension.rowCount === 1);
  }

  /** Connections by state, plus `total` and `lock_waits`. */
  async activity(): Promise<Record<string, number>> {
    const result = await this.client.query<{
      state: string;
      connections: number;
      lock_waits: number;
    }>(
      `SELECT coalesce(state, 'background') AS state, count(*)::int AS connections,
              count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS lock_waits
       FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1`,
    );
    const activity: Record<string, number> = { total: 0, lock_waits: 0 };
    for (const row of result.rows) {
      activity[row.state] = row.connections;
      activity["total"]! += row.connections;
      activity["lock_waits"]! += row.lock_waits;
    }
    return activity;
  }

  async waits(): Promise<PostgresWaits> {
    const events = await this.client.query<{ event: string; waiting: number }>(
      `SELECT wait_event_type || ':' || wait_event AS event, count(*)::int AS waiting
       FROM pg_stat_activity WHERE datname = current_database()
         AND pid <> pg_backend_pid() AND state = 'active' AND wait_event IS NOT NULL GROUP BY 1`,
    );
    const locks = await this.client.query<PostgresWaits["locks"][number]>(
      `SELECT concat_ws(':', l.locktype, l.database, l.relation, l.page, l.tuple,
                l.virtualxid, l.transactionid, l.classid, l.objid, l.objsubid) AS tag,
              l.mode, count(*)::int AS waiting,
              ARRAY(SELECT DISTINCT unnest(pg_blocking_pids(p)) FROM unnest(array_agg(l.pid)) AS p) AS blockers
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
       WHERE NOT l.granted AND a.datname = current_database()
       GROUP BY l.locktype, l.database, l.relation, l.page, l.tuple,
                l.virtualxid, l.transactionid, l.classid, l.objid, l.objsubid, l.mode`,
    );
    return {
      events: Object.fromEntries(
        events.rows.map((row) => [row.event, row.waiting]),
      ),
      locks: locks.rows,
    };
  }

  /** Cumulative counters per statement; the probe's own queries are left out. */
  async statements(): Promise<Record<string, StatementSample>> {
    const result = await this.client.query<{
      id: string;
      query: string;
      calls: string;
      total_exec_time: number;
      rows: string;
    }>(
      `SELECT queryid::text AS id, query, calls, total_exec_time, rows
       FROM pg_stat_statements
       WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
         AND query NOT LIKE '%pg_stat_%' AND queryid IS NOT NULL`,
    );
    const samples: Record<string, StatementSample> = {};
    for (const row of result.rows) {
      if (!this.queries.has(row.id)) this.queries.set(row.id, row.query);
      samples[row.id] = {
        calls: Number(row.calls),
        totalMs: row.total_exec_time,
        rows: Number(row.rows),
      };
    }
    return samples;
  }

  end(): Promise<void> {
    return this.client.end();
  }
}
