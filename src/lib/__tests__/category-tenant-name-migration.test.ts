import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261230012000_scope_category_name_uniqueness.sql",
    import.meta.url,
  ),
  "utf8",
);

describe("tenant-scoped category name uniqueness migration", () => {
  it("creates the organization + name unique key before dropping global name uniqueness", () => {
    const scopedIndex = migration.indexOf(
      "CREATE UNIQUE INDEX IF NOT EXISTS categories_organization_name_uidx",
    );
    const dropGlobalIndex = migration.indexOf("DROP INDEX IF EXISTS public.categories_name_key");

    expect(scopedIndex).toBeGreaterThanOrEqual(0);
    expect(dropGlobalIndex).toBeGreaterThan(scopedIndex);
    expect(migration).toContain("ON public.categories (organization_id, name)");
  });

  it("supports both constraint-backed and standalone legacy global name indexes", () => {
    expect(migration).toContain("DROP CONSTRAINT categories_name_key");
    expect(migration).toContain("DROP INDEX IF EXISTS public.categories_name_key");
  });
});
