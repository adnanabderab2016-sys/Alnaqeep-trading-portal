import { describe, expect, it } from "vitest";
import { normalizeKey } from "@/lib/platform/fields";
import { BUILTIN_TEMPLATES } from "@/lib/platform/templates";
import { buildMappingPlan } from "@/lib/platform/import.service";

describe("product import mapping plan — canonical base price", () => {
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
