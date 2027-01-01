import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseVerifiedStockQuantity } from "@/lib/platform/onyx-stock-quantity";

describe("Onyx current stock quantity contract", () => {
  it("accepts only explicit finite, non-negative quantities", () => {
    expect(parseVerifiedStockQuantity(0, null)).toBe(0);
    expect(parseVerifiedStockQuantity(null, "0")).toBe(0);
    expect(parseVerifiedStockQuantity("1,250", null)).toBe(1250);
    expect(parseVerifiedStockQuantity(null, null)).toBeNull();
    expect(parseVerifiedStockQuantity("", undefined)).toBeNull();
    expect(parseVerifiedStockQuantity("not available", null)).toBeNull();
    expect(parseVerifiedStockQuantity(-1, null)).toBeNull();
    expect(parseVerifiedStockQuantity(null, "-3")).toBeNull();
  });

  it("enforces the same rule at the SQL RPC and table default", () => {
    const rpcSql = readFileSync(
      resolve(
        process.cwd(),
        "supabase/migrations/20261230011600_serialize_import_chunk_with_cancel.sql",
      ),
      "utf8",
    );
    const ddlSql = readFileSync(
      resolve(process.cwd(), "supabase/migrations/20261230011700_preserve_unknown_onyx_stock.sql"),
      "utf8",
    );

    expect(rpcSql).toContain("_table = 'ai_stock_snapshot'");
    expect(rpcSql).toContain("stock_snapshot_quantity_required");
    expect(ddlSql).toContain("ALTER COLUMN quantity DROP DEFAULT");
    expect(ddlSql).not.toContain("UPDATE public.ai_stock_snapshot");
  });
});
