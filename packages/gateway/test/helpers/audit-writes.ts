import type pg from "pg";

// Makes every audit_events insert fail while `run` runs.
export async function withFailingAuditWrites(
  pool: pg.Pool,
  run: () => Promise<void>,
): Promise<void> {
  await pool.query(`CREATE FUNCTION refuse_audit() RETURNS TRIGGER AS $$
    BEGIN RAISE EXCEPTION 'audit storage unavailable'; END; $$ LANGUAGE plpgsql`);
  await pool.query(
    "CREATE TRIGGER refuse_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_audit()",
  );
  try {
    await run();
  } finally {
    await pool.query("DROP TRIGGER refuse_audit ON audit_events");
    await pool.query("DROP FUNCTION refuse_audit()");
  }
}
