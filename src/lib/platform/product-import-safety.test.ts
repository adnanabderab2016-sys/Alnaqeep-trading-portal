import { describe, expect, it } from "vitest";
import { stageUnsafeNewProducts, validateExistingStockImport } from "./product-import-safety";

const completeBasePriceRow = {
  sku: "NEW-1",
  name: "منتج تجريبي",
  unit: "كيس",
  stock: 25,
  price_wholesale_wholesale: 100,
};

describe("product import publication safety", () => {
  it("stages a new catalog-only product as inactive and hidden with unknown stock", () => {
    const result = stageUnsafeNewProducts([{ sku: "NEW-1", name: "قمح", unit: "كيس" }], new Set());

    expect(result.stagedSkus).toEqual(["NEW-1"]);
    expect(result.rows[0]).toMatchObject({
      stock_known: false,
      is_active: false,
      is_customer_visible: false,
    });
  });

  it("keeps existing product publication flags when stock and sale prices are absent", () => {
    const row = {
      sku: "EXIST-1",
      name: "منتج قائم",
      is_active: true,
      is_customer_visible: true,
    };
    const result = stageUnsafeNewProducts([row], new Set(["EXIST-1"]));

    expect(result.stagedSkus).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      ...row,
      stock_known: null,
      is_active: true,
      is_customer_visible: true,
    });
  });

  it("marks stock as known when a non-negative quantity is explicitly supplied", () => {
    const result = stageUnsafeNewProducts([{ sku: "NEW-2", stock: 0 }], new Set());

    expect(result.stockKnownCount).toBe(1);
    expect(result.rows[0]).toMatchObject({
      stock: 0,
      stock_known: true,
      is_active: false,
      is_customer_visible: false,
    });
  });

  it("keeps stable safety columns for a mixed existing/new batch", () => {
    const existing = {
      sku: "OLD-1",
      name: "منتج قائم",
      unit: "كيس",
      is_active: true,
      is_customer_visible: true,
    };
    const added = {
      sku: "NEW-3",
      name: "منتج جديد",
      unit: "كيس",
    };
    const result = stageUnsafeNewProducts([existing, added], new Set(["OLD-1"]));

    expect(result.rows[0]).toMatchObject({
      sku: "OLD-1",
      stock_known: null,
      is_active: true,
      is_customer_visible: true,
    });
    expect(result.rows[1]).toMatchObject({
      sku: "NEW-3",
      stock_known: false,
      is_active: false,
      is_customer_visible: false,
    });
    expect(Object.keys(result.rows[0] ?? {}).sort()).toEqual(
      Object.keys(result.rows[1] ?? {}).sort(),
    );
  });

  it("releases a previously hidden existing draft when known stock and base price arrive", () => {
    const result = stageUnsafeNewProducts(
      [{ sku: "OLD-DRAFT", stock: 12, price_wholesale_wholesale: 11400 }],
      new Set(["OLD-DRAFT"]),
    );

    expect(result.readyToPublishSkus).toEqual(["OLD-DRAFT"]);
    expect(result.stagedSkus).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      stock_known: true,
      is_active: null,
      is_customer_visible: null,
    });
  });

  it("publishes a candidate with known stock and a positive base price only", () => {
    const result = stageUnsafeNewProducts([completeBasePriceRow], new Set());

    expect(result.stagedSkus).toEqual([]);
    expect(result.readyToPublishSkus).toEqual(["NEW-1"]);
    expect(result.rows[0]).toMatchObject({
      stock_known: true,
      stock: 25,
      is_active: false,
      is_customer_visible: false,
    });
  });

  it("does not require explicit wholesale or retail rows when the base price is valid", () => {
    const result = stageUnsafeNewProducts(
      [{ ...completeBasePriceRow, price_wholesale: undefined, price_retail: undefined }],
      new Set(),
    );

    expect(result.stagedSkus).toEqual([]);
    expect(result.readyToPublishSkus).toEqual(["NEW-1"]);
  });

  it("stages a new product when the base price is zero or non-numeric", () => {
    const zero = stageUnsafeNewProducts(
      [{ ...completeBasePriceRow, price_wholesale_wholesale: 0 }],
      new Set(),
    );
    const invalid = stageUnsafeNewProducts(
      [{ ...completeBasePriceRow, price_wholesale_wholesale: "غير رقمي" }],
      new Set(),
    );

    expect(zero.stagedSkus).toEqual(["NEW-1"]);
    expect(invalid.stagedSkus).toEqual(["NEW-1"]);
    expect(zero.readyToPublishSkus).toEqual([]);
    expect(invalid.readyToPublishSkus).toEqual([]);
  });
});

describe("existing-product stock import guard", () => {
  it("accepts an explicit zero balance for a known SKU", () => {
    expect(
      validateExistingStockImport([{ sku: "KNOWN-1", stock: 0 }], new Set(["KNOWN-1"])),
    ).toEqual({ invalidRows: 0, unknownSkus: [] });
  });

  it("rejects a balance row for an SKU absent from the active catalog", () => {
    expect(
      validateExistingStockImport([{ sku: "NEW-1", stock: 12 }], new Set()),
    ).toEqual({
      invalidRows: 0,
      unknownSkus: ["NEW-1"],
    });
  });

  it("rejects missing SKU, missing, non-numeric and negative quantities", () => {
    const result = validateExistingStockImport(
      [
        { sku: "", stock: 10 },
        { sku: "KNOWN-1" },
        { sku: "KNOWN-2", stock: "   " },
        { sku: "KNOWN-3", stock: "غير رقمي" },
        { sku: "KNOWN-4", stock: -1 },
      ],
      new Set(["KNOWN-1", "KNOWN-2", "KNOWN-3", "KNOWN-4"]),
    );
    expect(result).toEqual({ invalidRows: 5, unknownSkus: [] });
  });
});
