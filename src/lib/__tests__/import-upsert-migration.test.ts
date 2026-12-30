import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261230011100_fix_import_upsert_parameter_binding.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("import upsert SQL parameter binding migration", () => {
  it("binds the JSON rows used by the dynamic upsert query", () => {
    expect(migration).toMatch(
      /EXECUTE _sql INTO _inserted,\s*_updated,\s*_skipped USING _rows;/,
    );
  });

  it("preserves the import table allow-list and tenant authorization guards", () => {
    expect(migration).toContain("IF NOT(_table=ANY(_allowed))");
    expect(migration).toContain("public.can_run_import(auth.uid())");
    expect(migration).toContain("dst.organization_id=EXCLUDED.organization_id");
    expect(migration).toContain("search_path TO 'public', 'pg_temp'");
  });
});
