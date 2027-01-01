import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261231030000_apply_pricing_batch_atomically.sql",
    import.meta.url,
  ),
  "utf8",
);
const importPriceMigration = readFileSync(
  new URL(
    "../../../supabase/migrations/20261231040000_import_prices_atomically_and_enforce_price_permissions.sql",
    import.meta.url,
  ),
  "utf8",
);
const expandedPriceBatchMigration = readFileSync(
  new URL(
    "../../../supabase/migrations/20270101020000_expand_atomic_pricing_batch_to_2000_rows.sql",
    import.meta.url,
  ),
  "utf8",
);
const importPriceService = readFileSync(
  new URL("../platform/product-prices.ts", import.meta.url),
  "utf8",
);
const importOrchestrator = readFileSync(
  new URL("../platform/import.service.ts", import.meta.url),
  "utf8",
);
const stockQuantityModule = readFileSync(
  new URL("../platform/onyx-stock-quantity.ts", import.meta.url),
  "utf8",
);
const applyModule = readFileSync(new URL("../pricing/apply.ts", import.meta.url), "utf8");
const quickEdit = readFileSync(
  new URL("../../components/admin/QuickEditPanel.tsx", import.meta.url),
  "utf8",
);

describe("atomic pricing persistence", () => {
  it("checks authenticated admin permission and binds all writes to the profile organization", () => {
    expect(migration).toContain("auth.uid()");
    expect(migration).toContain("public.can_edit_prices(_uid)");
    expect(migration).toContain("SELECT p.organization_id");
    expect(migration).toContain("p.organization_id = _org");
    expect(migration).toContain("pricing_permission_denied");
  });

  it("serializes concurrent batches and makes an identical replay idempotent", () => {
    expect(migration).toContain("PRIMARY KEY (organization_id, batch_id)");
    expect(migration).toContain("ON CONFLICT (organization_id, batch_id) DO NOTHING");
    expect(migration).toContain("pricing_batch_id_reused_with_different_payload");
    expect(migration).toContain("replayed := true");
    expect(migration).toContain("FOR UPDATE");
  });

  it("rejects stale previews, locked prices, duplicate rows and invalid values", () => {
    expect(migration).toContain("pricing_stale_preview");
    expect(migration).toContain("pricing_price_locked");
    expect(migration).toContain("pricing_batch_duplicate_product_tier");
    expect(migration).toContain("pricing_value_invalid");
    expect(migration).toContain("pricing_product_not_found_or_wrong_organization");
  });

  it("writes prices, detailed change logs, outbox-triggered rows and audit in one database transaction", () => {
    expect(migration).toContain("INSERT INTO public.product_prices");
    expect(migration).toContain("INSERT INTO public.price_change_log");
    expect(migration).toContain("INSERT INTO public.audit_logs");
    expect(migration).toContain("BEGIN;");
    expect(migration).toContain("COMMIT;");
    expect(migration).toContain(
      "REVOKE EXECUTE ON FUNCTION public.apply_pricing_batch(uuid, jsonb, text, text)",
    );
    expect(migration).toContain(
      "GRANT EXECUTE ON FUNCTION public.apply_pricing_batch(uuid, jsonb, text, text)",
    );
  });

  it("supports a full catalogue price file in one 2,000-row atomic transaction", () => {
    expect(expandedPriceBatchMigration).toContain("row_count <= 2000");
    expect(expandedPriceBatchMigration).toContain("jsonb_array_length(_rows) > 2000");
    expect(importPriceService).toContain("MAX_PRICING_BATCH_ROWS");
  });

  it("routes SKU-and-price-only Excel imports through existing products without catalogue writes", () => {
    expect(importOrchestrator).toContain("isPriceOnlyTemplate(sandbox.template)");
    expect(importOrchestrator).toContain('table_name: "product_prices"');
    expect(importOrchestrator).toContain("no_catalog_or_stock_writes: true");
    expect(importOrchestrator).toContain("selectStockRowsForCatalogUnit");
    expect(stockQuantityModule).toContain("matchPriceImportSkusToExistingProducts");
    expect(importOrchestrator).toContain("verifyProductPricesPersisted(supabase, priceRows)");
  });

  it("installs the exact RPC signature and refreshes PostgREST schema cache", () => {
    expect(importPriceMigration).toContain(
      "CREATE OR REPLACE FUNCTION public.apply_pricing_batch(",
    );
    expect(importPriceMigration).toContain("_batch_id uuid");
    expect(importPriceMigration).toContain("_rows jsonb");
    expect(importPriceMigration).toContain("_source text");
    expect(importPriceMigration).toContain("_reason text");
    expect(importPriceMigration).toContain(
      "CREATE TABLE IF NOT EXISTS public.pricing_apply_batches",
    );
    expect(importPriceMigration).toContain("NOTIFY pgrst, 'reload schema'");
  });

  it("lets import batches read the locked current price and retains engine stale-preview checks", () => {
    expect(importPriceMigration).toContain("_has_old_price");
    expect(importPriceMigration).toContain("IF _has_old_price");
    expect(importPriceMigration).toContain("IF _current_price IS NULL THEN");
    expect(importPriceMigration).toContain("_product_id, _tier, _old_price, round(_new_price, 2)");
    expect(importPriceMigration).toContain("pricing_stale_preview");
    expect(importPriceService).toContain('_source: "import"');
    expect(importPriceService).toContain("createProductPriceImportBatchId");
    expect(importOrchestrator).toContain("gate?.version ?? 1");
    expect(importPriceService).toContain("fileVersion");
  });

  it("blocks generic SECURITY DEFINER import writes to prices without price-edit permission", () => {
    expect(importPriceMigration).toContain("_table = 'product_prices'");
    expect(importPriceMigration).toContain("public.can_edit_prices(auth.uid())");
    expect(importPriceMigration).toContain("pricing_permission_denied");
    expect(importPriceMigration).toContain(
      "GRANT EXECUTE ON FUNCTION public.import_upsert_chunk(text,jsonb,text)",
    );
  });

  it("routes both the pricing engine and quick edit through the same RPC", () => {
    expect(applyModule).toContain('"apply_pricing_batch" as never');
    expect(applyModule).not.toContain('.from("product_prices").upsert');
    expect(applyModule).not.toContain('.from("price_change_log").insert');
    expect(quickEdit).toContain("applyExplicitPriceUpdates");
    expect(quickEdit).not.toContain("pricesRepo.upsert");
  });

  it("never presents unknown stock as a trusted quantity or writes stock from quick edit", () => {
    expect(quickEdit).toContain("stockKnown: product.stock_known === true");
    expect(quickEdit).toContain('"غير معروف"');
    expect(quickEdit).toContain("editable: false");
    expect(quickEdit).toContain("تعديل المخزون المباشر متوقف");
    expect(quickEdit).not.toContain("productsRepo.update");
    expect(quickEdit).not.toContain("productsRepo.setStock");
  });
});
