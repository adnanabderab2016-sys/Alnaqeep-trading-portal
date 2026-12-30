import { describe, expect, it } from "vitest";
import { stageUnsafeNewProducts } from "./product-import-safety";

const completeCommercialRow = {
  sku: "NEW-1",
  name: "منتج تجريبي",
  unit: "كيس",
  stock: 25,
  price_wholesale_wholesale: 100,
  price_wholesale: 110,
  price_retail: 120,
};

describe("product import publication safety", () => {
  it("stages a new catalog-only product as inactive and hidden with unknown stock", () => {
    const result = stageUnsafeNewProducts(
      [{ sku: "NEW-1", name: "قمح", unit: "كيس" }],
      new Set(),
    );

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
    const result = stageUnsafeNewProducts(
      [{ sku: "NEW-2", stock: 0 }],
      new Set(),
    );

    expect(result.stockKnownCount).toBe(1);
    expect(result.rows[0]).toMatchObject({
      stock: 0,
      stock_known: true,
      is_active: false,
      is_customer_visible: false,
    });
  });

  it("does not stage a new product only when stock and all customer tiers are present", () => {
    const result = stageUnsafeNewProducts([completeCommercialRow], new Set());

    expect(result.stagedSkus).toEqual([]);
    expect(result.readyToPublishSkus).toEqual(["NEW-1"]);
    expect(result.rows[0]).toMatchObject({
      stock_known: true,
      stock: 25,
      is_active: false,
      is_customer_visible: false,
    });
  });

  it("requires all tier prices and rejects zero or non-numeric prices for publication", () => {
    const result = stageUnsafeNewProducts(
      [{ ...completeCommercialRow, price_retail: 0 }],
      new Set(),
    );

    expect(result.stagedSkus).toEqual(["NEW-1"]);
    expect(result.rows[0]).toMatchObject({
      is_active: false,
      is_customer_visible: false,
    });
  });
});
