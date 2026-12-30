import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const upsertMigration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261230011100_fix_import_upsert_parameter_binding.sql",
    import.meta.url,
  ),
  "utf8",
);
const cancelMigration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261230011500_cancel_stale_empty_import_jobs.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("import chunk and cancellation transaction boundary", () => {
  it("serializes authenticated chunk writes with cancellation on the same job row", () => {
    expect(upsertMigration).toContain("FOR UPDATE OF j");
    expect(upsertMigration).toContain("import_lock_not_found");
    expect(upsertMigration).toContain("import_lock_owner_mismatch");
    expect(upsertMigration).toContain("import_job_not_running");
  });

  it("commits progress counters in the same transaction as the upsert", () => {
    expect(upsertMigration).toContain(
      "rows_inserted=COALESCE(rows_inserted,0)+_inserted",
    );
    expect(upsertMigration).toContain(
      "rows_updated=COALESCE(rows_updated,0)+_updated",
    );
    expect(upsertMigration).toContain(
      "resume_cursor=GREATEST(COALESCE(resume_cursor,0),1)",
    );
  });

  it("cancellation waits on the same job row and refuses any committed progress", () => {
    expect(cancelMigration).toContain("FOR UPDATE");
    expect(cancelMigration).toContain("rows_inserted, 0) <> 0");
    expect(cancelMigration).toContain("rows_updated, 0) <> 0");
    expect(cancelMigration).toContain("resume_cursor, 0) <> 0");
    expect(cancelMigration).toContain("DELETE FROM public.import_locks");
  });
});
