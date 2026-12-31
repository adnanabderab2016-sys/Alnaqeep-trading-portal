import { describe, expect, it } from "vitest";
import { coerceValue } from "@/lib/platform/fields";
import {
  assertImportJobFullyWritten,
  buildImportedPricingCascadeRows,
  MAX_PRICING_BATCH_ROWS,
  matchPriceImportSkusToExistingProducts,
  hasExplicitSalePrice,
  assertProductPricesPersisted,
  buildProductPriceInputs,
  createProductPriceImportBatchId,
  resolveProductPriceInputs,
  resolveEffectiveTierPrices,
  type ProductPriceRow,
} from "@/lib/platform/product-prices";
import type { ImportJobResult } from "@/lib/import-upsert";

const baseResult: ImportJobResult = {
  jobId: "job-price-1",
  written: 3,
  inserted: 3,
  updated: 0,
  deduped: 0,
  failed: 0,
  read: 3,
  durationMs: 20,
  status: "completed",
};

const prices: ProductPriceRow[] = [
  { product_id: "product-1", tier: "wholesale_wholesale", price: 4500 },
  { product_id: "product-1", tier: "wholesale", price: 4600 },
  { product_id: "product-1", tier: "retail", price: 4700 },
];

describe("product price persistence guards", () => {
  it("supports one atomic file batch for up to 2,000 product-tier prices", () => {
    expect(MAX_PRICING_BATCH_ROWS).toBe(2000);
  });

  it("requires every price-import row to contain at least one positive sale price", () => {
    expect(hasExplicitSalePrice({ price_wholesale_wholesale: 12000 })).toBe(true);
    expect(hasExplicitSalePrice({ price_retail: "12,000" })).toBe(false);
    expect(hasExplicitSalePrice({ price_wholesale: 0 })).toBe(false);
    expect(hasExplicitSalePrice({ price_retail: null })).toBe(false);
  });

  it("matches exact and Arabic-digit SKUs only to existing products", () => {
    const result = matchPriceImportSkusToExistingProducts(
      ["10101001", "١٠١٠١٠٠٢", "MISSING"],
      [
        { id: "product-1", sku: "10101001" },
        { id: "product-2", sku: "10101002" },
      ],
    );
    expect(result.productIdsBySku.get("10101001")).toBe("product-1");
    expect(result.productIdsBySku.get("١٠١٠١٠٠٢")).toBe("product-2");
    expect(result.missingSkus).toEqual(["MISSING"]);
  });

  it("uses the canonical base price for absent wholesale and retail rows without persisting overrides", () => {
    expect(resolveEffectiveTierPrices([{ tier: "wholesale_wholesale", price: 11400 }])).toEqual({
      prices: { wholesale_wholesale: 11400, wholesale: 11400, retail: 11400 },
      explicitPrices: { wholesale_wholesale: true, wholesale: false, retail: false },
    });
  });

  it("preserves explicit wholesale overrides while retail continues to inherit base", () => {
    expect(
      resolveEffectiveTierPrices([
        { tier: "wholesale_wholesale", price: 11400 },
        { tier: "wholesale", price: 12000 },
      ]),
    ).toEqual({
      prices: { wholesale_wholesale: 11400, wholesale: 12000, retail: 11400 },
      explicitPrices: { wholesale_wholesale: true, wholesale: true, retail: false },
    });
  });
  it("stores one generic 11,400 source price only as the base tier", () => {
    const inputs = buildProductPriceInputs([{ sku: "A-114", price_wholesale_wholesale: 11400 }]);
    expect(inputs).toEqual([{ sku: "A-114", tier: "wholesale_wholesale", price: 11400 }]);
    expect(resolveProductPriceInputs(inputs, new Map([["A-114", "product-114"]]))).toEqual([
      { product_id: "product-114", tier: "wholesale_wholesale", price: 11400 },
    ]);
    expect(inputs).toHaveLength(1);
  });

  it("does not duplicate one generic price across other customer tiers", () => {
    const inputs = buildProductPriceInputs([{ sku: "A-114", price_wholesale_wholesale: 11400 }]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0]?.tier).toBe("wholesale_wholesale");
  });

  it("rejects invalid prices with the exact spreadsheet row before catalog writes begin", () => {
    expect(() =>
      buildProductPriceInputs([{ sku: "A-114" }, { sku: "A-115", price_wholesale: 0 }]),
    ).toThrow(/A-115 في صف الملف 3/);
    expect(() => buildProductPriceInputs([{ sku: "A-114", price_retail: "غير رقمي" }])).toThrow(
      /A-114 في صف الملف 2/,
    );
  });

  it("deduplicates identical SKU/tier prices and rejects conflicting duplicate values", () => {
    expect(
      buildProductPriceInputs([
        { sku: "A-114", price_wholesale_wholesale: 11400 },
        { sku: "A-114", price_wholesale_wholesale: 11400 },
      ]),
    ).toEqual([{ sku: "A-114", tier: "wholesale_wholesale", price: 11400 }]);

    expect(() =>
      buildProductPriceInputs([
        { sku: "A-114", price_wholesale_wholesale: 11400 },
        { sku: "A-114", price_wholesale_wholesale: 11500 },
      ]),
    ).toThrow(/صفّي الملف 2 و3/);
  });

  it("rejects imported prices with more than two decimal places instead of silently rounding", () => {
    expect(() => buildProductPriceInputs([{ sku: "A-114", price_retail: 125.678 }])).toThrow(
      /بحد أقصى منزلتين عشريتين/,
    );
    expect(buildProductPriceInputs([{ sku: "A-114", price_retail: 125.67 }])).toEqual([
      { sku: "A-114", tier: "retail", price: 125.67 },
    ]);
  });

  it("parses Arabic and Persian digits with Arabic decimal and thousands separators", () => {
    expect(coerceValue("price_wholesale_wholesale", "١٢٬٣٤٥٫٦٧")).toBe(12345.67);
    expect(coerceValue("price_wholesale_wholesale", "۱۲٬۳۴۵٫۶۷")).toBe(12345.67);
    expect(coerceValue("price_wholesale_wholesale", "12,345.67")).toBe(12345.67);
    expect(coerceValue("price_wholesale_wholesale", "12.345,67")).toBe(12345.67);
    expect(coerceValue("price_wholesale_wholesale", "12,5")).toBe(12.5);
    expect(coerceValue("price_wholesale_wholesale", "نص غير رقمي")).toBeNull();
  });

  it("applies the Smart Pricing cascade in base → wholesale → retail order", () => {
    const product = { id: "p1", name: "صنف اختبار", sku: "A-1", unit: "كرتون", category_id: null };
    const rules = [
      {
        id: "w-rule", scope: "default" as const, product_id: null, category_id: null, unit: null,
        tier: "wholesale" as const, basis: "base" as const, mode: "markup_percent" as const,
        value: 10, rounding: 0, is_active: true,
      },
      {
        id: "r-rule", scope: "default" as const, product_id: null, category_id: null, unit: null,
        tier: "retail" as const, basis: "base" as const, mode: "markup_percent" as const,
        value: 20, rounding: 0, is_active: true,
      },
    ];
    expect(buildImportedPricingCascadeRows(
      [{ product_id: "p1", tier: "wholesale_wholesale", price: 100 }],
      [product], [], rules,
    )).toEqual([
      { product_id: "p1", tier: "wholesale_wholesale", price: 100 },
      { product_id: "p1", tier: "wholesale", price: 110 },
      { product_id: "p1", tier: "retail", price: 120 },
    ]);
  });

  it("inherits the base price for wholesale and retail when no tier rules are active", () => {
    const product = { id: "p1", name: "صنف اختبار", sku: "A-1", unit: null, category_id: null };
    expect(buildImportedPricingCascadeRows(
      [{ product_id: "p1", tier: "wholesale_wholesale", price: 100 }],
      [product], [], [],
    )).toEqual([
      { product_id: "p1", tier: "wholesale_wholesale", price: 100 },
      { product_id: "p1", tier: "wholesale", price: 100 },
      { product_id: "p1", tier: "retail", price: 100 },
    ]);
  });

  it("preserves manual locks and rejects an imported value that conflicts with a locked tier", () => {
    const product = { id: "p1", name: "صنف اختبار", sku: "A-1", unit: null, category_id: null };
    const stored = [{ product_id: "p1", tier: "wholesale" as const, price: 120, is_locked: true }];
    expect(buildImportedPricingCascadeRows(
      [{ product_id: "p1", tier: "wholesale_wholesale", price: 100 }],
      [product], stored, [],
    )).toEqual([
      { product_id: "p1", tier: "wholesale_wholesale", price: 100 },
      { product_id: "p1", tier: "retail", price: 100 },
    ]);
    expect(() => buildImportedPricingCascadeRows(
      [{ product_id: "p1", tier: "wholesale", price: 125 }],
      [product], stored, [],
    )).toThrow(/مقفول يدويًا/);
  });

  it("derives a stable, distinct UUID for an identical price-import chunk", async () => {
    const rows = [{ product_id: "product-1", tier: "wholesale_wholesale" as const, price: 11400 }];
    const first = await createProductPriceImportBatchId("file-sha", 1, 0, rows);
    const replay = await createProductPriceImportBatchId("file-sha", 1, 0, rows);
    const nextVersion = await createProductPriceImportBatchId("file-sha", 2, 0, rows);
    const changed = await createProductPriceImportBatchId("file-sha", 1, 0, [
      { ...rows[0]!, price: 11500 },
    ]);

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(replay).toBe(first);
    expect(nextVersion).not.toBe(first);
    expect(changed).not.toBe(first);
  });

  it("rejects a price row whose saved product id cannot be resolved", () => {
    const inputs = buildProductPriceInputs([{ sku: "MISSING", price_retail: 12000 }]);
    expect(() => resolveProductPriceInputs(inputs, new Map())).toThrow(/لم يُعثر على الصنف/);
  });
  it("accepts a complete import result", () => {
    expect(() => assertImportJobFullyWritten(baseResult, 3, "حفظ الأسعار")).not.toThrow();
  });

  it("rejects a completed job when all price rows failed", () => {
    expect(() =>
      assertImportJobFullyWritten(
        { ...baseResult, written: 0, inserted: 0, failed: 3 },
        3,
        "حفظ الأسعار",
      ),
    ).toThrow(/لم يكتمل حفظ الأسعار/);
  });

  it("rejects partial writes even when the import job status says completed", () => {
    expect(() =>
      assertImportJobFullyWritten(
        { ...baseResult, written: 2, inserted: 2, failed: 0 },
        3,
        "حفظ الأسعار",
      ),
    ).toThrow(/2 من 3/);
  });

  it("accounts for rows deduplicated by the import engine", () => {
    expect(() =>
      assertImportJobFullyWritten({ ...baseResult, read: 4, deduped: 1 }, 4, "حفظ الأسعار"),
    ).not.toThrow();
  });

  it("confirms the exact tier values read back from the database", () => {
    expect(() =>
      assertProductPricesPersisted(prices, [
        { ...prices[0], price: "4500.00" },
        prices[1],
        prices[2],
      ]),
    ).not.toThrow();
  });

  it("rejects a missing persisted tier", () => {
    expect(() => assertProductPricesPersisted(prices, prices.slice(0, 2))).toThrow(
      /لم يتم تأكيد حفظ جميع أسعار البيع/,
    );
  });

  it("rejects a persisted price that differs from the submitted value", () => {
    expect(() =>
      assertProductPricesPersisted(prices, [prices[0], prices[1], { ...prices[2], price: 4600 }]),
    ).toThrow(/القيمة المختلفة/);
  });
});
