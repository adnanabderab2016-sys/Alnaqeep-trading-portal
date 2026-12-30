import { describe, expect, it } from "vitest";
import {
  dedupeRows,
  normalizeRow,
  onConflictOf,
  prepareUpsertBatch,
} from "../import-upsert";

describe("tenant-scoped category import key", () => {
  it("deduplicates workbook rows by name but writes with the organization-scoped index", () => {
    const rows = [
      { name: "القمح" },
      { name: "القمح" },
      { name: "الدقيق" },
    ].map((row) => normalizeRow("categories", row));

    const result = dedupeRows("categories", rows);
    const prepared = prepareUpsertBatch("categories", [
      { name: "القمح" },
      { name: "القمح" },
      { name: "الدقيق" },
    ]);

    expect(result.unique).toHaveLength(2);
    expect(result.duplicated).toBe(1);
    expect(prepared.deduped).toBe(1);
    expect(prepared.onConflict).toBe("organization_id,name");
    expect(onConflictOf("categories")).toBe("organization_id,name");
  });

  it("keeps product and price conflict targets unchanged", () => {
    expect(onConflictOf("products")).toBe("sku");
    expect(onConflictOf("product_prices")).toBe("product_id,tier");
  });
});
