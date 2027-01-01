import { describe, it, expect } from "vitest";
import {
  canonicalBasePrice,
  computePrice,
  previewPricing,
  previewPricingCascade,
  resolveRule,
  roundTo,
  summarizePreview,
  type PricingRule,
  type PricingTarget,
} from "@/lib/pricing/engine";
import {
  EMPLOYEE_ROLES,
  ROLES,
  ROLE_PERMISSIONS,
  employeePermissionMatrix,
} from "@/lib/registry/permissions";
import { PAGES } from "@/lib/registry/pages";

const target: PricingTarget = {
  productId: "p1",
  name: "سكر",
  sku: "S1",
  categoryId: "c1",
  unit: "كرتون",
  base: 100,
  cost: 80,
  current: { wholesale_wholesale: 90, wholesale: 95, retail: 100 },
  locked: { retail: true },
};

const rule = (o: Partial<PricingRule>): PricingRule => ({
  id: o.id ?? "r",
  scope: o.scope ?? "default",
  product_id: o.product_id ?? null,
  category_id: o.category_id ?? null,
  unit: o.unit ?? null,
  tier: o.tier ?? "wholesale",
  basis: o.basis ?? "base",
  mode: o.mode ?? "markup_percent",
  value: o.value ?? 0,
  rounding: o.rounding ?? 0,
  is_active: o.is_active ?? true,
});

describe("محرك التسعير — أولوية القواعد", () => {
  it("الصنف يسبق الوحدة والمجموعة والافتراضي", () => {
    const rules = [
      rule({ id: "def", scope: "default", value: 5 }),
      rule({ id: "cat", scope: "category", category_id: "c1", value: 10 }),
      rule({ id: "unit", scope: "unit", unit: "كرتون", value: 15 }),
      rule({ id: "prod", scope: "product", product_id: "p1", value: 20 }),
    ];
    expect(resolveRule(rules, target, "wholesale")?.id).toBe("prod");
    expect(resolveRule(rules.slice(0, 3), target, "wholesale")?.id).toBe("unit");
    expect(resolveRule(rules.slice(0, 2), target, "wholesale")?.id).toBe("cat");
    expect(resolveRule(rules.slice(0, 1), target, "wholesale")?.id).toBe("def");
  });

  it("يتجاهل القواعد الموقوفة وقواعد مستوى آخر", () => {
    const rules = [
      rule({ id: "off", is_active: false, value: 10 }),
      rule({ id: "other", tier: "retail", value: 10 }),
    ];
    expect(resolveRule(rules, target, "wholesale")).toBeNull();
  });
});

describe("محرك التسعير — الاحتساب", () => {
  it("نسبة إضافة على الأساس", () => {
    expect(computePrice(rule({ mode: "markup_percent", basis: "base", value: 20 }), target)).toBe(
      120,
    );
  });
  it("هامش ربح من سعر البيع", () => {
    expect(computePrice(rule({ mode: "margin_percent", basis: "cost", value: 20 }), target)).toBe(
      100,
    );
  });
  it("سعر ثابت وإضافة مبلغ", () => {
    expect(computePrice(rule({ mode: "fixed", value: 77 }), target)).toBe(77);
    expect(
      computePrice(rule({ mode: "delta", basis: "current", tier: "wholesale", value: -5 }), target),
    ).toBe(90);
  });
  it("التقريب", () => {
    expect(roundTo(103.4, 5)).toBe(105);
    expect(computePrice(rule({ mode: "markup_percent", value: 3, rounding: 5 }), target)).toBe(105);
  });
  it("لا ينتج سعر سالب", () => {
    expect(computePrice(rule({ mode: "delta", basis: "base", value: -500 }), target)).toBe(0);
  });
});

describe("محرك التسعير — السعر الأساسي للفئات", () => {
  const baseOnlyTarget: PricingTarget = {
    productId: "p-base",
    name: "مكرونة",
    sku: "10101010",
    categoryId: null,
    unit: "كرتون",
    base: 11400,
    cost: null,
    current: { wholesale_wholesale: 11400, wholesale: 0, retail: 0 },
    locked: {},
  };

  it("does not infer the base price from a customer-tier price", () => {
    expect(canonicalBasePrice({ wholesale_wholesale: 0, wholesale: 120, retail: 150 })).toBe(0);
    expect(canonicalBasePrice({ wholesale_wholesale: 100, wholesale: 120, retail: 150 })).toBe(100);
  });

  it("does not apply a base-based rule when the canonical base price is missing", () => {
    const missingBaseTarget = {
      ...baseOnlyTarget,
      base: 0,
      current: { wholesale_wholesale: 0, wholesale: 105, retail: 130 },
    };
    const [line] = previewPricing(
      [rule({ tier: "wholesale", basis: "base", value: 10 })],
      [missingBaseTarget],
      ["wholesale"],
      { fallbackToBase: true },
    );
    expect(line).toMatchObject({ nextPrice: 105, willApply: false, skipReason: "missing_basis" });
  });

  it("blocks rules when the selected cost basis is unavailable", () => {
    const targetWithoutCost = {
      ...baseOnlyTarget,
      cost: null,
      current: { wholesale_wholesale: 11400, wholesale: 10500, retail: 13000 },
    };
    const [line] = previewPricing(
      [rule({ tier: "wholesale", basis: "cost", value: 15 })],
      [targetWithoutCost],
      ["wholesale"],
    );
    expect(line).toMatchObject({
      nextPrice: 10500,
      willApply: false,
      skipReason: "missing_basis",
    });
  });

  it("blocks zero-price results instead of writing an unusable sale price", () => {
    const [line] = previewPricing(
      [rule({ tier: "wholesale", basis: "base", mode: "markup_percent", value: -100 })],
      [baseOnlyTarget],
      ["wholesale"],
      { fallbackToBase: true },
    );
    expect(line).toMatchObject({
      nextPrice: 0,
      willApply: false,
      skipReason: "invalid_result",
    });
  });

  it("uses the imported base price as the fallback for wholesale and retail", () => {
    const lines = previewPricing([], [baseOnlyTarget], ["wholesale", "retail"], {
      fallbackToBase: true,
    });
    expect(lines.map((line) => [line.tier, line.nextPrice, line.willApply])).toEqual([
      ["wholesale", 11400, true],
      ["retail", 11400, true],
    ]);
  });

  it("cascades a changed base price into wholesale and retail rules", () => {
    const rules = [
      rule({ id: "base-fixed", tier: "wholesale_wholesale", mode: "fixed", value: 120 }),
      rule({ id: "wholesale-10", tier: "wholesale", basis: "base", value: 10 }),
      rule({ id: "retail-20", tier: "retail", basis: "base", value: 20 }),
    ];
    const lines = previewPricingCascade(rules, [baseOnlyTarget]);

    expect(lines.map((line) => [line.tier, line.nextPrice, line.willApply])).toEqual([
      ["wholesale_wholesale", 120, true],
      ["wholesale", 132, true],
      ["retail", 144, true],
    ]);
  });

  it("calculates differentiated customer tiers only from explicit pricing rules", () => {
    const rules = [
      rule({ id: "wholesale-10", tier: "wholesale", basis: "base", value: 10 }),
      rule({ id: "retail-20", tier: "retail", basis: "base", value: 20 }),
    ];
    const lines = previewPricing(rules, [baseOnlyTarget], ["wholesale", "retail"], {
      fallbackToBase: true,
    });
    expect(lines.map((line) => [line.tier, line.nextPrice, line.ruleId])).toEqual([
      ["wholesale", 12540, "wholesale-10"],
      ["retail", 13680, "retail-20"],
    ]);
  });
});

describe("محرك التسعير — المعاينة والقفل", () => {
  const rules = [
    rule({ id: "d", scope: "default", tier: "wholesale", value: 10 }),
    rule({ id: "dr", scope: "default", tier: "retail", value: 50 }),
  ];
  const lines = previewPricing(rules, [target], ["wholesale", "retail", "wholesale_wholesale"]);

  it("لا يطبّق أي تغيير على مستوى مقفول", () => {
    const retail = lines.find((l) => l.tier === "retail")!;
    expect(retail.locked).toBe(true);
    expect(retail.willApply).toBe(false);
    expect(retail.skipReason).toBe("locked");
  });

  it("يحسب الفرق ويعلّم ما بلا قاعدة", () => {
    const w = lines.find((l) => l.tier === "wholesale")!;
    expect(w.nextPrice).toBe(110);
    expect(w.willApply).toBe(true);
    expect(lines.find((l) => l.tier === "wholesale_wholesale")!.skipReason).toBe("no_rule");
  });

  it("الملخص متسق", () => {
    const s = summarizePreview(lines);
    expect(s.total).toBe(3);
    expect(s.willApply).toBe(1);
    expect(s.locked).toBe(1);
    expect(s.noRule).toBe(1);
  });
});

describe("مصفوفة صلاحيات الموظفين", () => {
  it("تضم الأدوار الوظيفية الخمسة فقط", () => {
    expect([...EMPLOYEE_ROLES]).toEqual([
      "system_admin",
      "accountant",
      "sales",
      "warehouse",
      "developer",
    ]);
    expect(employeePermissionMatrix().roles.map((r) => r.role)).toEqual([...EMPLOYEE_ROLES]);
  });

  it("لا يتضمن دور العميل أي صلاحية إدارية (فصل تام)", () => {
    expect(ROLE_PERMISSIONS.customer).toEqual([]);
    expect(EMPLOYEE_ROLES).not.toContain("customer");
    expect(ROLES.sales.label).toBe("المبيعات");
    expect(ROLES.developer.label).toBe("المبرمج");
  });

  it("صلاحيات التسعير مسندة بشكل صحيح", () => {
    expect(ROLE_PERMISSIONS.system_admin).toContain("pricing.apply");
    expect(ROLE_PERMISSIONS.accountant).toContain("pricing.preview");
    expect(ROLE_PERMISSIONS.accountant).not.toContain("pricing.apply");
    expect(ROLE_PERMISSIONS.warehouse).not.toContain("pricing.apply");
    expect(ROLE_PERMISSIONS.developer).toContain("devai.view");
  });

  it("صفحة محرك التسعير مسجلة مركزيًا", () => {
    const page = PAGES.find((p) => p.id === "pricing");
    expect(page?.route).toBe("/admin/pricing");
    expect(page?.permission).toBe("pricing.rules.view");
  });
});
