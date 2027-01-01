import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const migrationRoot = new URL("../../../supabase/migrations/", import.meta.url);
const stockMigration = readFileSync(
  new URL("20261230011200_add_product_stock_known.sql", migrationRoot),
  "utf8",
);
const fractionalStockMigration = readFileSync(
  new URL("20270101040000_preserve_fractional_product_stock.sql", migrationRoot),
  "utf8",
);
const orderMigration = readFileSync(
  new URL("20261230011300_require_known_stock_for_orders.sql", migrationRoot),
  "utf8",
);
const onyxStockMigration = readFileSync(
  new URL("20261230011400_harden_verified_onyx_stock_sync.sql", migrationRoot),
  "utf8",
);
const productImportStockMigration = readFileSync(
  new URL("20261231020000_mark_product_stock_known_from_explicit_import.sql", migrationRoot),
  "utf8",
);
const basePriceOrderMigration = readFileSync(
  new URL("20261230011900_use_base_price_fallback_for_customer_orders.sql", migrationRoot),
  "utf8",
);
const stockTemplate = readFileSync(new URL("../platform/templates.ts", import.meta.url), "utf8");

describe("known-stock database safeguards", () => {
  it("preserves fractional values across Onyx and AI stock sync plus rollback", () => {
    const syncMigration = readFileSync(
      new URL("20270101041000_preserve_fractional_stock_sync.sql", migrationRoot),
      "utf8",
    );
    expect(syncMigration).toContain("total_qty::numeric(14,3)");
    expect(syncMigration).toContain("qty::numeric(14,3)");
    expect(syncMigration).toContain("(c->>'old')::numeric(14,3)");
    expect(syncMigration).toContain("(ch->>'new')::numeric(14,3)");
    expect(syncMigration).not.toContain("floor(total_qty)::integer");
    expect(syncMigration).not.toContain("floor(qty)::int");
    expect(syncMigration).not.toContain("floor(c.qty)::int");
    expect(syncMigration).toContain("stock_quantity_precision_exceeds_3_decimals");
  });

  it("enforces whole-unit stock availability and pending reservations in the order RPC", () => {
    const syncMigration = readFileSync(
      new URL("20270101041000_preserve_fractional_stock_sync.sql", migrationRoot),
      "utf8",
    );
    expect(syncMigration).toContain("CREATE OR REPLACE FUNCTION public.create_order");
    expect(syncMigration).toContain("FOR UPDATE");
    expect(syncMigration).toContain("_requested_qty <> trunc(_requested_qty)");
    expect(syncMigration).toContain("floor(COALESCE(_prod.stock, 0))");
    expect(syncMigration).toContain("o.status::text IN ('pending', 'reviewing')");
    expect(syncMigration).toContain("COALESCE(o.stock_deducted, false) IS FALSE");
    expect(syncMigration).toContain("_reserved_qty + COALESCE(_current_order_qty, 0) + _qty");
    expect(syncMigration).toContain("insufficient_product_stock");
    expect(syncMigration).toContain(
      "REVOKE EXECUTE ON FUNCTION public.create_order(jsonb, text) FROM PUBLIC, anon",
    );
  });

  it("stores fractional stock and baseline quantities without lossy rounding", () => {
    expect(fractionalStockMigration).toMatch(/ALTER COLUMN stock TYPE numeric\(14,3\)/i);
    expect(fractionalStockMigration).toMatch(/ALTER COLUMN stock_baseline TYPE numeric\(14,3\)/i);
    expect(fractionalStockMigration).not.toMatch(/UPDATE\s+public\.products/i);
  });

  it("adds a default-false stock_known marker without assuming old balances are verified", () => {
    expect(stockMigration).toMatch(
      /ADD COLUMN IF NOT EXISTS stock_known boolean NOT NULL DEFAULT false/i,
    );
    expect(stockMigration).toContain("False means unknown, not zero");
    expect(stockMigration).not.toMatch(/UPDATE\s+public\.products/i);
  });

  it("only marks stock known from complete, explicit warehouse snapshot quantities", () => {
    expect(onyxStockMigration).toContain("missing_quantity_rows = 0");
    expect(onyxStockMigration).toContain("stock_known = true");
    expect(onyxStockMigration).toContain("quantity IS NULL");
    expect(onyxStockMigration).not.toMatch(/COALESCE\(quantity,\s*0\)/i);
    const warehouseTemplateStart = stockTemplate.indexOf('key: "onyx.stock.warehouse"');
    const movementsTemplateStart = stockTemplate.indexOf('key: "onyx.movements"');
    const warehouseTemplate = stockTemplate.slice(warehouseTemplateStart, movementsTemplateStart);
    expect(warehouseTemplate).toContain(
      'col("quantity", "الكمية", ["quantity", "الكميه", "الرصيد"], {',
    );
    expect(warehouseTemplate).toContain("required: true");
    expect(onyxStockMigration).toContain("old_stock_known");
    expect(onyxStockMigration).toContain(
      "stock_known = coalesce((c->>'old_stock_known')::boolean, false)",
    );
  });

  it("requires explicitly known stock and positive customer-tier price at order creation", () => {
    expect(orderMigration).toContain("AND p.stock_known IS TRUE");
    expect(orderMigration).toContain("IF _price IS NULL OR _price <= 0");
    expect(orderMigration).toContain(
      "REVOKE EXECUTE ON FUNCTION public.create_order(jsonb, text) FROM PUBLIC, anon",
    );
    expect(orderMigration).toContain(
      "GRANT EXECUTE ON FUNCTION public.create_order(jsonb, text) TO authenticated, service_role",
    );
  });

  it("derives verified product stock from an explicit balance on the server", () => {
    expect(productImportStockMigration).toContain("product_stock_quantity_invalid");
    expect(productImportStockMigration).toContain("Ignore client-supplied stock_known");
    expect(productImportStockMigration).toContain(
      "stock_known=CASE WHEN EXCLUDED.stock_known IS TRUE",
    );
    expect(productImportStockMigration).toContain("e.value ? 'stock'");
    expect(productImportStockMigration).toContain(
      "EXCLUDED.stock_known IS TRUE THEN TRUE ELSE dst.stock_known",
    );
  });

  it("uses the tenant-scoped base price when a customer-tier override is absent", () => {
    expect(basePriceOrderMigration).toContain("base_price_fallback");
    expect(basePriceOrderMigration).toContain("pp.tier = 'wholesale_wholesale'");
    expect(basePriceOrderMigration).toContain("pp.organization_id = public.current_org_id()");
    expect(basePriceOrderMigration).toContain("source_tier");
    expect(basePriceOrderMigration).toContain("base_price_fallback_must_be_available");
  });

  it("requires known stock at the atomic stock-deduction boundary", () => {
    expect(orderMigration).toContain("AND p.stock_known IS TRUE");
    expect(orderMigration).toContain(
      "REVOKE EXECUTE ON FUNCTION public.apply_order_stock() FROM PUBLIC, anon, authenticated",
    );
    expect(orderMigration).toContain("apply_order_stock_must_require_known_stock");
  });
});
