import { describe, expect, it } from "vitest";
import {
  BUILTIN_TEMPLATES,
  buildAutoTemplate,
  detectTemplate,
  isPriceOnlyTemplate,
  isStockBalanceTemplate,
  mapHeaders,
} from "./templates";

const catalogHeaders = [
  "م",
  "رقم الصنف",
  "اسم الصنف",
  "الوحدة",
  "رقم المجموعة",
  "الاسم الأجنبي",
  "رقم الباركود",
  "العبوه",
  "وحدة رئيسية",
  "نوع الصنف",
  "التكلفة الأولية",
  "رقم المجموعة (2)",
  "المجموعات الفرعية",
];

describe("semantic import template detection", () => {
  it("routes a 13-column item master to products.master, not stock balances", () => {
    expect(detectTemplate(BUILTIN_TEMPLATES, catalogHeaders)?.template.key).toBe("products.master");
    expect(buildAutoTemplate(BUILTIN_TEMPLATES, catalogHeaders)?.key).not.toContain("onyx.stock");
  });

  it("maps the supplied barcode and package/unit headers into product fields", () => {
    const template = BUILTIN_TEMPLATES.find((entry) => entry.key === "products.master");
    expect(template).toBeDefined();
    const { map } = mapHeaders(template!, ["رقم الصنف", "اسم الصنف", "العبوه", "رقم الباركود"]);
    expect(map["العبوه"]).toBe("unit");
    expect(map["رقم الباركود"]).toBe("barcode");
  });

  it("routes SKU plus sale price to an existing-products-only price template", () => {
    const headers = ["رقم الصنف", "السعر"];
    const detected = detectTemplate(BUILTIN_TEMPLATES, headers);
    const automatic = buildAutoTemplate(BUILTIN_TEMPLATES, headers);
    expect(detected?.template.key).toBe("products.prices");
    expect(automatic?.key).toBe("products.prices.auto");
    expect(isPriceOnlyTemplate(automatic!)).toBe(true);
  });

  it("routes mixed catalog, stock and generic-price workbooks through product import", () => {
    const headers = [
      "رقم الصنف",
      "اسم الصنف",
      "الوحدة",
      "الكمية\nالمتوفرة",
      "السعر",
    ];
    const detected = detectTemplate(BUILTIN_TEMPLATES, headers);
    const automatic = buildAutoTemplate(BUILTIN_TEMPLATES, headers);

    expect(detected?.template.key).toBe("products.master");
    expect(isStockBalanceTemplate(detected!.template)).toBe(false);
    expect(automatic?.key).toBe("products.master.auto");
    expect(isStockBalanceTemplate(automatic!)).toBe(false);

    const mapping = mapHeaders(detected!.template, headers).map;
    expect(mapping["رقم الصنف"]).toBe("sku");
    expect(mapping["اسم الصنف"]).toBe("name");
    expect(mapping["الوحدة"]).toBe("unit");
    expect(mapping["الكمية\nالمتوفرة"]).toBe("stock");
    expect(mapping["السعر"]).toBe("price_wholesale_wholesale");
  });

  it("keeps stock-only balance workbooks on the existing-products-only template", () => {
    const detected = detectTemplate(BUILTIN_TEMPLATES, [
      "رقم الصنف",
      "اسم الصنف",
      "الوحدة",
      "الرصيد",
    ]);
    const automatic = buildAutoTemplate(BUILTIN_TEMPLATES, [
      "رقم الصنف",
      "اسم الصنف",
      "الوحدة",
      "الرصيد",
    ]);

    expect(detected?.template.key).toBe("onyx.stock");
    expect(isStockBalanceTemplate(detected!.template)).toBe(true);
    expect(automatic?.key).toBe("onyx.stock.auto");
    expect(isStockBalanceTemplate(automatic!)).toBe(true);
  });

  it("selects the stock template only when an explicit balance header exists", () => {
    const detected = detectTemplate(BUILTIN_TEMPLATES, [
      "رقم الصنف",
      "اسم الصنف",
      "الوحدة",
      "الرصيد",
    ]);
    expect(detected?.template.key).toBe("onyx.stock");
  });

  it("keeps an auto-detected partial stock template under the update-only guard", () => {
    const automatic = buildAutoTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "رصيد المخزون"]);
    expect(automatic?.key).toBe("onyx.stock.auto");
    expect(isStockBalanceTemplate(automatic!)).toBe(true);
  });

  it("does not mistake SKU and balance columns for stock movements", () => {
    const headers = ["رقم الصنف", "الرصيد"];
    expect(detectTemplate(BUILTIN_TEMPLATES, headers)?.template.key).not.toBe("onyx.movements");
    expect(buildAutoTemplate(BUILTIN_TEMPLATES, headers)?.key).not.toContain("onyx.movements");
  });

  it("requires both an explicit movement date and movement type", () => {
    const detected = detectTemplate(BUILTIN_TEMPLATES, [
      "رقم الصنف",
      "تاريخ الحركة",
      "نوع الحركة",
      "وارد",
      "منصرف",
    ]);
    expect(detected?.template.key).toBe("onyx.movements");
  });

  it("requires an explicit warehouse identity for warehouse snapshots", () => {
    expect(detectTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "المخزن", "الكمية"])?.template.key).toBe(
      "onyx.stock.warehouse",
    );
  });
});
