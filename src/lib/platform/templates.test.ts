import { describe, expect, it } from "vitest";
import { BUILTIN_TEMPLATES, buildAutoTemplate, detectTemplate } from "./templates";

describe("unified import template detection", () => {
  it("selects the product master for a catalog file without a stock quantity column", () => {
    const detected = detectTemplate(
      BUILTIN_TEMPLATES,
      ["رقم الصنف", "اسم الصنف", "رقم الباركود", "العبوه"],
    );

    expect(detected?.template.key).toBe("products.master");
  });

  it("selects stock balances only when a quantity column is present", () => {
    const detected = detectTemplate(
      BUILTIN_TEMPLATES,
      ["رقم الصنف", "الرصيد"],
    );

    expect(detected?.template.key).toBe("onyx.stock");
  });

  it("does not use the stock template as an automatic fallback without quantity", () => {
    const detected = buildAutoTemplate(
      BUILTIN_TEMPLATES,
      ["رقم الصنف"],
    );

    expect(detected?.key).not.toContain("onyx.stock");
  });

});
