import { describe, expect, it } from "vitest";
import { normalizeKey } from "@/lib/platform/fields";
import { BUILTIN_TEMPLATES } from "@/lib/platform/templates";
import {
  buildMappingPlan,
  preferPriceOnlyTemplateForMultiUnitFile,
  preferStockBalanceTemplateForMultiUnitFile,
} from "@/lib/platform/import.service";

describe("product import mapping plan — canonical base price", () => {
  it("maps base_price and price_wholesale_of_wholesale as the base tier and keeps explicit tier columns separate", () => {
    const stockTemplate = BUILTIN_TEMPLATES.find((template) => template.key === "onyx.stock");
    expect(stockTemplate).toBeDefined();
    const basePricePlan = buildMappingPlan(stockTemplate!, [
      "رقم الصنف",
      "اسم الصنف",
      "base_price",
    ]);
    const wholesaleOfWholesalePlan = buildMappingPlan(stockTemplate!, [
      "رقم الصنف",
      "اسم الصنف",
      "price_wholesale_of_wholesale",
      "price_wholesale",
      "price_retail",
    ]);

    expect(basePricePlan.map.base_price).toBe("price_wholesale_wholesale");
    expect(wholesaleOfWholesalePlan.map.price_wholesale_of_wholesale).toBe(
      "price_wholesale_wholesale",
    );
    expect(wholesaleOfWholesalePlan.map.price_wholesale).toBe("price_wholesale");
    expect(wholesaleOfWholesalePlan.map.price_retail).toBe("price_retail");
    expect(wholesaleOfWholesalePlan.fields.slice(0, 3).map((field) => field.field)).toEqual([
      "price_wholesale_wholesale",
      "price_wholesale",
      "price_retail",
    ]);
  });

  it("offers a price-only mapping for SKU plus sale price without requiring name, unit or stock", () => {
    const priceTemplate = BUILTIN_TEMPLATES.find((template) => template.key === "products.prices");
    expect(priceTemplate).toBeDefined();
    const plan = buildMappingPlan(priceTemplate!, ["رقم الصنف", "السعر"]);
    expect(plan.map["رقم الصنف"]).toBe("sku");
    expect(plan.map["السعر"]).toBe("price_wholesale_wholesale");
    expect(plan.missingRequired).toEqual([]);
    expect(plan.fields.find((field) => field.field === "sku")?.required).toBe(true);
    expect(plan.fields.find((field) => field.field === "name")?.required).toBeFalsy();
  });

  it("auto-selects the generic imported price as the first visible base-price option", () => {
    const stockTemplate = BUILTIN_TEMPLATES.find((template) => template.key === "onyx.stock");
    expect(stockTemplate).toBeDefined();
    const plan = buildMappingPlan(
      stockTemplate!,
      ["رقم الصنف", "اسم الصنف", "الوحدة", "الرصيد", "السعر"],
      { [normalizeKey("السعر")]: "price_wholesale" },
    );

    expect(plan.map["السعر"]).toBe("price_wholesale_wholesale");
    expect(plan.fields.slice(0, 3).map((field) => field.field)).toEqual([
      "price_wholesale_wholesale",
      "price_wholesale",
      "price_retail",
    ]);
    expect(plan.fields[0]?.label).toContain("السعر الأساسي");
    expect(plan.fields[0]?.label).toContain("المستورد");
  });
});

describe("automatic multi-unit price-only selection", () => {
  const parsedFile = (rows: Record<string, unknown>[]) => ({
    fileName: "multi-unit-prices.xlsx",
    size: 4096,
    sheet: "ورقة1",
    sheets: ["ورقة1"],
    headers: ["رقم الصنف", "الوحدة", "السعر"],
    rows,
    kind: "sheet" as const,
    notes: [],
    hash: "test-hash",
  });

  it("selects price-only import when the same SKU appears in multiple units", () => {
    const selected = preferPriceOnlyTemplateForMultiUnitFile(
      parsedFile([
        { "رقم الصنف": "10103002", الوحدة: "قطمه", السعر: 1275 },
        { "رقم الصنف": "10103002", الوحدة: "أنصاف", السعر: 5100 },
      ]),
      BUILTIN_TEMPLATES,
    );

    expect(selected?.key).toBe("products.prices");
  });

  it("leaves single-unit catalog imports on the normal catalog template", () => {
    const selected = preferPriceOnlyTemplateForMultiUnitFile(
      parsedFile([
        { "رقم الصنف": "10103002", الوحدة: "أنصاف", السعر: 5100 },
        { "رقم الصنف": "10103003", الوحدة: "أنصاف", السعر: 5200 },
      ]),
      BUILTIN_TEMPLATES,
    );

    expect(selected).toBeNull();
  });
});


describe("automatic multi-unit stock-balance selection", () => {
  const parsedStockFile = (rows: Record<string, unknown>[]) => ({
    fileName: "multi-unit-stock.xlsx",
    size: 8192,
    sheet: "ورقة1",
    sheets: ["ورقة1"],
    headers: ["رقم الصنف", "اسم الصنف", "الوحدة", "الرصيد", "السعر"],
    rows,
    kind: "sheet" as const,
    notes: [],
    hash: "stock-test-hash",
  });

  it("selects the existing-product stock workflow for a SKU repeated in different units", () => {
    const selected = preferStockBalanceTemplateForMultiUnitFile(
      parsedStockFile([
        { "رقم الصنف": "10103002", "اسم الصنف": "صنف 1", "الوحدة": "قطمه", "الرصيد": 83, "السعر": 1275 },
        { "رقم الصنف": "10103002", "اسم الصنف": "صنف 1", "الوحدة": "أنصاف", "الرصيد": 20.75, "السعر": 5100 },
      ]),
      BUILTIN_TEMPLATES,
    );

    expect(selected?.key).toBe("onyx.stock");
  });

  it("does not override the standard workflow for SKUs with one unit each", () => {
    const selected = preferStockBalanceTemplateForMultiUnitFile(
      parsedStockFile([
        { "رقم الصنف": "10103002", "اسم الصنف": "صنف 1", "الوحدة": "أنصاف", "الرصيد": 20, "السعر": 5100 },
        { "رقم الصنف": "10103003", "اسم الصنف": "صنف 2", "الوحدة": "أنصاف", "الرصيد": 5, "السعر": 5200 },
      ]),
      BUILTIN_TEMPLATES,
    );

    expect(selected).toBeNull();
  });
});
