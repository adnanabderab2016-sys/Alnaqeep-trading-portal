import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261230011500_cancel_stale_empty_import_jobs.sql",
    import.meta.url,
  ),
  "utf8",
);
const screen = readFileSync(new URL("../../routes/admin.import-logs.tsx", import.meta.url), "utf8");

describe("safe stale import cancellation", () => {
  it("requires an authenticated import administrator in the active organization", () => {
    expect(migration).toContain("_uid IS NULL OR NOT public.can_run_import(_uid)");
    expect(migration).toContain("organization_id = _org");
    expect(migration).toContain("FOR UPDATE");
  });

  it("only cancels an idle job with no committed rows or progress", () => {
    expect(migration).toContain("interval '15 minutes'");
    expect(migration).toContain("rows_inserted, 0) <> 0");
    expect(migration).toContain("rows_updated, 0) <> 0");
    expect(migration).toContain("resume_cursor, 0) <> 0");
    expect(migration).toContain("FROM public.import_snapshots");
    expect(migration).toContain("import_job_may_have_committed_rows");
    expect(migration).toContain("t.organization_id = $2");
  });

  it("updates status, releases only the matching lock, and records an audit event", () => {
    expect(migration).toContain("status = 'cancelled'");
    expect(migration).toContain("cancelled_at = clock_timestamp()");
    expect(migration).toContain("DELETE FROM public.import_locks");
    expect(migration).toContain("job_id = _job");
    expect(migration).toContain("'import_cancelled_stale_empty'");
    expect(migration).toContain("INSERT INTO public.audit_logs");
  });

  it("restricts execution to authenticated users and routes the UI through the RPC", () => {
    expect(migration).toContain(
      "REVOKE EXECUTE ON FUNCTION public.import_cancel_stale_empty_job(uuid) FROM PUBLIC, anon",
    );
    expect(migration).toContain(
      "GRANT EXECUTE ON FUNCTION public.import_cancel_stale_empty_job(uuid) TO authenticated",
    );
    expect(screen).toContain('rpc("import_cancel_stale_empty_job"');
    expect(screen).not.toContain('.from("import_jobs").update');
  });
});
