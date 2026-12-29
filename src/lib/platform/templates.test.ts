import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES, buildAutoTemplate, detectTemplate, mapHeaders } from "./templates";

describe("unified import template detection", () => {
  it("selects the product master for a catalog file without a stock quantity column", () => {
    const detected = detectTemplate(BUILTIN_TEMPLATES, [
      "رقم الصنف",
      "اسم الصنف",
      "رقم الباركود",
      "العبوه",
    ]);

    expect(detected?.template.key).toBe("products.master");
  });

  it("detects stock balances by a quantity header, not a movement template", () => {
    const detected = detectTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "الرصيد"]);

    expect(detected?.template.key).toBe("onyx.stock");
  });

  it("detects a 13-column item master without carrying over a previous stock template", () => {
    const headers = [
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
    const detected = detectTemplate(BUILTIN_TEMPLATES, headers);

    expect(detected?.template.key).toBe("products.master");
  });

  it("does not use the stock template as an automatic fallback without quantity", () => {
    const detected = buildAutoTemplate(BUILTIN_TEMPLATES, ["رقم الصنف"]);

    expect(detected?.key).not.toContain("onyx.stock");
  });

  it("requires a balance column when the stock-only template is selected manually", () => {
    const template = BUILTIN_TEMPLATES.find((item) => item.key === "onyx.stock")!;
    const result = mapHeaders(template, ["رقم الصنف", "اسم الصنف", "العبوه"]);

    expect(result.missingRequired).toContain("stock");
  });
});
