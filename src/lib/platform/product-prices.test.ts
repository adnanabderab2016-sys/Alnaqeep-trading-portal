import { describe, expect, it } from "vitest";
import { selectStockRowsForCatalogUnit, parseVerifiedStockQuantity } from "./onyx-stock-quantity";
import {
  buildProductPriceImportPlan,
  selectPriceRowsForCatalogUnit,
  partitionProductPriceChanges,
  type ProductPriceRow,
} from "./product-prices";

describe("unit-aware stock import", () => {
  it("selects only the exact catalog unit and preserves fractional quantity", () => {
    const result = selectStockRowsForCatalogUnit(
      [
        { sku: "10103002", unit: "قطمه", stock: 83, __sourceRowNumber: 12 },
        { sku: "10103002", unit: "أنصاف", stock: 20.75, __sourceRowNumber: 13 },
      ],
      [{ id: "p-1", sku: "10103002", unit: "انصاف" }],
    );
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ stock: 20.75, __sourceRowNumber: 13 });
    expect(result.skippedRows).toEqual([
      { sku: "10103002", row: 12, sourceUnit: "قطمه", catalogUnit: "انصاف" },
    ]);
  });

  it("never sums alternative package units and rejects a missing unit match", () => {
    const result = selectStockRowsForCatalogUnit(
      [
        { sku: "SKU-1", unit: "حبة", stock: 83 },
        { sku: "SKU-1", unit: "كرتون", stock: 20.75 },
      ],
      [{ id: "p-1", sku: "SKU-1", unit: "كرتون" }],
    );
    expect(result.rows[0]?.stock).toBe(20.75);
    expect(result.rows[0]?.stock).not.toBe(103.75);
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

  it("rejects duplicate exact-unit rows and stock precision over three decimals", () => {
    expect(() =>
      selectStockRowsForCatalogUnit(
        [
          { sku: "SKU-3", unit: "كرتون", stock: 10 },
          { sku: "SKU-3", unit: "كرتون", stock: 11 },
        ],
        [{ id: "p-3", sku: "SKU-3", unit: "كرتون" }],
      ),
    ).toThrow("أكثر من صف مخزون واحد");
    expect(parseVerifiedStockQuantity(1.2345, undefined)).toBeNull();
    expect(parseVerifiedStockQuantity(20.75, undefined)).toBe(20.75);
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

describe("unit-aware price import", () => {
  it("selects only the source row matching the product's saved sale unit", () => {
    const selection = selectPriceRowsForCatalogUnit(
      [
        {
          sku: "10103002",
          unit: "قطمه",
          price_wholesale_wholesale: 1275,
          __sourceRowNumber: 12,
        },
        {
          sku: "10103002",
          unit: "أنصاف",
          price_wholesale_wholesale: 5100,
          __sourceRowNumber: 13,
        },
      ],
      [{ id: "product-1", sku: "10103002", unit: "انصاف" }],
    );

    expect(selection.rows).toHaveLength(1);
    expect(selection.rows[0]).toMatchObject({
      sku: "10103002",
      unit: "أنصاف",
      price_wholesale_wholesale: 5100,
      __sourceRowNumber: 13,
    });
    expect(selection.productIdsBySku.get("10103002")).toBe("product-1");
    expect(selection.skippedRows).toEqual([
      {
        sku: "10103002",
        row: 12,
        sourceUnit: "قطمه",
        catalogUnit: "انصاف",
      },
    ]);
  });

  it("selects the carton price rather than the piece price when the catalog unit is carton", () => {
    const selection = selectPriceRowsForCatalogUnit(
      [
        { sku: "10405001", unit: "قطمه", price_wholesale_wholesale: 2950 },
        { sku: "10405001", unit: "كيس", price_wholesale_wholesale: 14750 },
      ],
      [{ id: "product-2", sku: "10405001", unit: "كيس" }],
    );

    expect(selection.rows).toHaveLength(1);
    expect(selection.rows[0]?.price_wholesale_wholesale).toBe(14750);
    expect(selection.skippedRows).toHaveLength(1);
  });

  it("fails closed when none of the source units matches the saved product unit", () => {
    expect(() =>
      selectPriceRowsForCatalogUnit(
        [
          { sku: "SKU-1", unit: "قطمه", price_wholesale_wholesale: 25 },
          { sku: "SKU-1", unit: "حبه", price_wholesale_wholesale: 5 },
        ],
        [{ id: "product-3", sku: "SKU-1", unit: "كرتون" }],
      ),
    ).toThrow("لا يوجد صف في الملف يطابق وحدة الصنف المسجلة");
  });

  it("rejects a blank source unit when the workbook maps a unit column", () => {
    expect(() =>
      selectPriceRowsForCatalogUnit(
        [{ sku: "SKU-2", unit: "", price_wholesale_wholesale: 50 }],
        [{ id: "product-4", sku: "SKU-2", unit: "كرتون" }],
      ),
    ).toThrow("تعذر مطابقة وحدة الصنف");
  });

  it("keeps legacy price files without a unit column compatible", () => {
    const rows = [{ sku: "SKU-3", price_wholesale_wholesale: 125 }];
    const selection = selectPriceRowsForCatalogUnit(
      rows,
      [{ id: "product-5", sku: "SKU-3", unit: "كرتون" }],
    );

    expect(selection.rows).toEqual(rows);
    expect(selection.skippedRows).toEqual([]);
  });

  it("rejects unknown products before any price write", () => {
    expect(() =>
      selectPriceRowsForCatalogUnit(
        [{ sku: "MISSING", unit: "كرتون", price_wholesale_wholesale: 10 }],
        [],
      ),
    ).toThrow("أرقام الأصناف غير الموجودة في الكتالوج");
  });

  it("does not rewrite a price that was already saved at the requested value", () => {
    const partition = partitionProductPriceChanges(
      [{ product_id: "product-1", tier: "wholesale_wholesale", price: 5100 }],
      [{
        product_id: "product-1",
        tier: "wholesale_wholesale",
        price: "5100.00",
        is_locked: false,
      }],
    );

    expect(partition.changedRows).toEqual([]);
    expect(partition.unchangedRows).toHaveLength(1);
  });

  it("uses the saved old price as an optimistic concurrency baseline", () => {
    const partition = partitionProductPriceChanges(
      [{ product_id: "product-2", tier: "wholesale_wholesale", price: 5150 }],
      [{
        product_id: "product-2",
        tier: "wholesale_wholesale",
        price: "5100.00",
        is_locked: false,
      }],
    );

    expect(partition.unchangedRows).toEqual([]);
    expect(partition.changedRows).toEqual([
      {
        product_id: "product-2",
        tier: "wholesale_wholesale",
        price: 5150,
        old_price: 5100,
      },
    ]);
  });

  it("uses zero as the baseline when a price tier does not exist yet", () => {
    const partition = partitionProductPriceChanges(
      [{ product_id: "product-3", tier: "wholesale_wholesale", price: 200 }],
      [],
    );

    expect(partition.changedRows[0]).toMatchObject({ price: 200, old_price: 0 });
  });

  it("rejects a changed locked price but accepts an identical locked price", () => {
    const expected: ProductPriceRow[] = [
      { product_id: "product-4", tier: "retail", price: 300 },
    ];
    expect(() =>
      partitionProductPriceChanges(
        expected,
        [{
          product_id: "product-4",
          tier: "retail",
          price: 250,
          is_locked: true,
        }],
      ),
    ).toThrow("مقفل ولا يطابق السعر المطلوب");

    expect(
      partitionProductPriceChanges(
        expected,
        [{
          product_id: "product-4",
          tier: "retail",
          price: 300,
          is_locked: true,
        }],
      ).unchangedRows,
    ).toHaveLength(1);
  });

  it("preserves original workbook row numbers when a selected SKU repeats", () => {
    const selection = selectPriceRowsForCatalogUnit(
      [
        { sku: "SKU-4", unit: "كرتون", price_wholesale_wholesale: 100, __sourceRowNumber: 21 },
        { sku: "SKU-4", unit: "كرتون", price_wholesale_wholesale: 110, __sourceRowNumber: 22 },
      ],
      [{ id: "product-6", sku: "SKU-4", unit: "كرتون" }],
    );

    expect(() => buildProductPriceImportPlan(selection.rows)).toThrow(
      "صفّي الملف 21 و22",
    );
  });
});
