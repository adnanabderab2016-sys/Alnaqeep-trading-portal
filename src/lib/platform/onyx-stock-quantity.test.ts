import { describe, expect, it } from "vitest";
import { parseVerifiedStockQuantity, selectStockRowsForCatalogUnit } from "./onyx-stock-quantity";

describe("unit-aware stock import", () => {
  it("selects only the row matching the saved product unit and preserves fractional stock", () => {
    const result = selectStockRowsForCatalogUnit(
      [
        { sku: "10103002", unit: "قطمه", stock: 83, __sourceRowNumber: 12 },
        { sku: "10103002", unit: "أنصاف", stock: 20.75, __sourceRowNumber: 13 },
      ],
      [{ id: "p-1", sku: "10103002", unit: "انصاف" }],
    );

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      sku: "10103002",
      unit: "أنصاف",
      stock: 20.75,
      __sourceRowNumber: 13,
    });
    expect(result.skippedRows).toEqual([
      { sku: "10103002", row: 12, sourceUnit: "قطمه", catalogUnit: "انصاف" },
    ]);
    expect(result.fractionalRows).toBe(1);
    expect(result.orderableProducts).toBe(1);
  });

  it("never adds quantities from different package units", () => {
    const result = selectStockRowsForCatalogUnit(
      [
        { sku: "SKU-1", unit: "حبة", stock: 83 },
        { sku: "SKU-1", unit: "كرتون", stock: 20.75 },
      ],
      [{ id: "p-1", sku: "SKU-1", unit: "كرتون" }],
    );
    expect(result.rows[0]?.stock).toBe(20.75);
    expect(result.rows[0]?.stock).not.toBe(103.75);
  });

  it("rejects a SKU when no exact catalog-unit row exists", () => {
    expect(() =>
      selectStockRowsForCatalogUnit(
        [
          { sku: "SKU-2", unit: "قطمه", stock: 7 },
          { sku: "SKU-2", unit: "حبة", stock: 2 },
        ],
        [{ id: "p-2", sku: "SKU-2", unit: "كرتون" }],
      ),
    ).toThrow("لا يوجد صف مخزون يطابق وحدة الصنف المسجلة");
  });

  it("rejects multiple stock rows matching the same saved unit", () => {
    expect(() =>
      selectStockRowsForCatalogUnit(
        [
          { sku: "SKU-3", unit: "كرتون", stock: 10 },
          { sku: "SKU-3", unit: "كرتون", stock: 11 },
        ],
        [{ id: "p-3", sku: "SKU-3", unit: "كرتون" }],
      ),
    ).toThrow("أكثر من صف مخزون واحد");
  });

  it("rejects missing, negative, non-numeric and over-precision stock", () => {
    expect(parseVerifiedStockQuantity(undefined, undefined)).toBeNull();
    expect(parseVerifiedStockQuantity(-1, undefined)).toBeNull();
    expect(parseVerifiedStockQuantity("غير معروف", undefined)).toBeNull();
    expect(parseVerifiedStockQuantity(1.2345, undefined)).toBeNull();
    expect(parseVerifiedStockQuantity(20.75, undefined)).toBe(20.75);
    expect(parseVerifiedStockQuantity(1.4, undefined)).toBe(1.4);
  });

  it("does not expose a fractional balance below one whole sale unit", () => {
    const result = selectStockRowsForCatalogUnit(
      [{ sku: "SKU-4", unit: "كيس", stock: 0.025 }],
      [{ id: "p-4", sku: "SKU-4", unit: "كيس" }],
    );
    expect(result.orderableProducts).toBe(0);
    expect(result.belowOneUnitProducts).toBe(1);
  });
});
