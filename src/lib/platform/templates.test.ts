import { describe, expect, it } from "vitest";
import {
  BUILTIN_TEMPLATES,
  buildAutoTemplate,
  detectTemplate,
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
    expect(detectTemplate(BUILTIN_TEMPLATES, catalogHeaders)?.template.key).toBe(
      "products.master",
    );
    expect(buildAutoTemplate(BUILTIN_TEMPLATES, catalogHeaders)?.key).not.toContain(
      "onyx.stock",
    );
  });

  it("maps the supplied barcode and package/unit headers into product fields", () => {
    const template = BUILTIN_TEMPLATES.find((entry) => entry.key === "products.master");
    expect(template).toBeDefined();
    const { map } = mapHeaders(template!, [
      "رقم الصنف",
      "اسم الصنف",
      "العبوه",
      "رقم الباركود",
    ]);
    expect(map["العبوه"]).toBe("unit");
    expect(map["رقم الباركود"]).toBe("barcode");
  });

  it("selects the stock template only when an explicit balance header exists", () => {
    expect(
      detectTemplate(BUILTIN_TEMPLATES, [
        "رقم الصنف",
        "اسم الصنف",
        "الوحدة",
        "الرصيد",
      ])?.template.key,
    ).toBe("onyx.stock");
  });

  it("keeps an auto-detected partial stock template under the update-only guard", () => {
    const automatic = buildAutoTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "رصيد المخزون"]);
    expect(automatic?.key).toBe("onyx.stock.auto");
    expect(isStockBalanceTemplate(automatic!)).toBe(true);
  });

  it("does not mistake SKU and balance columns for stock movements", () => {
    const headers = ["رقم الصنف", "الرصيد"];
    expect(detectTemplate(BUILTIN_TEMPLATES, headers)?.template.key).not.toBe(
      "onyx.movements",
    );
    expect(buildAutoTemplate(BUILTIN_TEMPLATES, headers)?.key).not.toContain(
      "onyx.movements",
    );
  });

  it("requires both an explicit movement date and movement type", () => {
    expect(
      detectTemplate(BUILTIN_TEMPLATES, [
        "رقم الصنف",
        "تاريخ الحركة",
        "نوع الحركة",
        "وارد",
        "منصرف",
      ])?.template.key,
    ).toBe("onyx.movements");
  });

  it("requires an explicit warehouse identity for warehouse snapshots", () => {
    expect(
      detectTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "المخزن", "الكمية"])?.template.key,
    ).toBe("onyx.stock.warehouse");
  });
});
