import { describe, expect, it } from "vitest";
import { matchStock } from "./stock-reconcile";

describe("stock reconciliation integrity", () => {
  it("does not convert a missing warehouse quantity into zero or a partial total", () => {
    const result = matchStock(
      [
        { sku: "SKU-1", warehouse: "المخزن الأول", quantity: 12 },
        { sku: "SKU-1", warehouse: "المخزن الثاني", quantity: null },
      ],
      [{ id: "product-1", sku: "SKU-1", stock: 12, stock_known: true }],
    );

    expect(result.analyticalSkus).toBe(1);
    expect(result.matched).toBe(0);
    expect(result.willUpdate).toBe(0);
    expect(result.unmatched).toEqual([
      { sku: "SKU-1", qty: null, reason: "quantity_missing" },
    ]);
  });

  it("marks equal numeric stock as an update when the stored stock was not verified", () => {
    const result = matchStock(
      [{ sku: "SKU-2", warehouse: "المخزن", quantity: 0 }],
      [{ id: "product-2", sku: "SKU-2", stock: 0, stock_known: false }],
    );

    expect(result.matched).toBe(1);
    expect(result.willUpdate).toBe(1);
    expect(result.unchanged).toBe(0);
    expect(result.changes[0]).toMatchObject({
      productId: "product-2",
      from: 0,
      to: 0,
    });
  });

  it("counts a product as unchanged only when the stock value and known flag are both verified", () => {
    const result = matchStock(
      [{ sku: "SKU-3", warehouse: "المخزن", quantity: 7 }],
      [{ id: "product-3", sku: "SKU-3", stock: 7, stock_known: true }],
    );

    expect(result.matched).toBe(1);
    expect(result.willUpdate).toBe(0);
    expect(result.unchanged).toBe(1);
    expect(result.changes).toEqual([]);
  });
});
