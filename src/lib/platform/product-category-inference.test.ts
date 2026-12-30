import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRODUCT_CATEGORY_SETTINGS,
  buildProductCategoryPlan,
  validateProductCategoryPlan,
  type ProductCategoryInferenceSettings,
  type ExistingProductCategory,
} from "@/lib/platform/product-category-inference";

const rows = [
  { sku: "10101010", name: "قمح 50 كجم" },
  { sku: "10101013", name: "بر 25 ك" },
  { sku: "10102001", name: "جشوش 50 كجم" },
  { sku: "10201001", name: "دقيق 50 ك" },
  { sku: "10202001", name: "طحين 25 كجم" },
  { sku: "10301001", name: "سكر 50 ك" },
  { sku: "10301002", name: "سكر 25 كجم" },
];

describe("product category hierarchy inference", () => {
  it("groups SKU prefixes and names Arabic wheat/flour/sugar categories", () => {
    const plan = buildProductCategoryPlan(rows);
    const groupNames = new Map(
      plan.nodes
        .filter((node) => node.level === "group")
        .map((node) => [node.skuPrefix, node.name]),
    );
    expect(groupNames.get("101")).toBe("القمح");
    expect(groupNames.get("102")).toBe("الدقيق");
    expect(groupNames.get("103")).toBe("السكر");

    const group101 = plan.nodes.find((node) => node.key === "group:101");
    const subgroup10101 = plan.nodes.find((node) => node.key === "group:101/subcategory:10101");
    expect(group101?.productCount).toBe(3);
    expect(subgroup10101?.productCount).toBe(2);
    expect(subgroup10101?.parentKey).toBe("group:101");
    expect(plan.assignments.find((entry) => entry.sku === "10101010")?.nodeKey).toBe(
      "group:101/subcategory:10101",
    );
    expect(plan.assignments.find((entry) => entry.sku === "10102001")?.nodeKey).toBe(
      "group:101/subcategory:10102",
    );
  });

  it("ignores package sizes and units when counting the most common name terms", () => {
    const plan = buildProductCategoryPlan([
      { sku: "20101001", name: "دقيق 50 كجم" },
      { sku: "20101002", name: "دقيق 25 كجم" },
      { sku: "20101003", name: "طحين 1 × 10 ك" },
    ]);
    const group = plan.nodes.find((node) => node.skuPrefix === "201" && node.level === "group");
    expect(group?.name).toBe("الدقيق");
    expect(group?.topTerms[0]).toEqual({ term: "الدقيق", count: 3 });
  });

  it("excludes Arabic package and transport descriptors from category naming", () => {
    const plan = buildProductCategoryPlan([
      { sku: "21101001", name: "سكر 50 كجم كرتونة 10 حبات" },
      { sku: "21101002", name: "سكر 25 ك كرتون 20 حبة" },
      { sku: "21101003", name: "سكر 10 كجم عبوة 12 قطعة" },
    ]);
    const group = plan.nodes.find((node) => node.level === "group" && node.skuPrefix === "211");
    expect(group?.name).toBe("السكر");
    expect(group?.topTerms).toEqual([{ term: "السكر", count: 3 }]);
  });

  it("does not inflate product counts or term frequency for repeated rows with the same SKU", () => {
    const plan = buildProductCategoryPlan([
      { sku: "22101001", name: "سكر 50 كجم" },
      { sku: "22101001", name: "سكر 50 كجم" },
      { sku: "22101002", name: "سكر 25 كجم" },
    ]);
    const group = plan.nodes.find((node) => node.level === "group" && node.skuPrefix === "221");
    expect(group?.productCount).toBe(2);
    expect(group?.topTerms[0]).toEqual({ term: "السكر", count: 2 });
  });

  it("reports missing, non-numeric, and too-short SKUs instead of silently leaving them uncategorized", () => {
    const plan = buildProductCategoryPlan([
      { sku: "", name: "صنف بلا رقم" },
      { sku: "A-10101010", name: "صنف برمز مختلط" },
      { sku: "10", name: "صنف برقم قصير" },
    ]);
    expect(plan.unassignedRows).toBe(3);
    expect(plan.unassignedProducts.map((row) => row.reason)).toEqual([
      "missing_sku",
      "invalid_sku",
      "short_sku",
    ]);
    expect(plan.rowsWithoutSku).toBe(2);
    expect(plan.rowsWithoutMatchingPrefix).toBe(1);
  });

  it("uses the first meaningful term for a single product and flags it for review", () => {
    const plan = buildProductCategoryPlan([{ sku: "40101001", name: "زيت نباتي 1 لتر" }]);
    const node = plan.nodes.find((entry) => entry.level === "group");
    expect(node?.name).toBe("الزيت");
    expect(node?.fallbackReason).toBe("single_item");
  });

  it("resolves ties deterministically using the first encountered term", () => {
    const plan = buildProductCategoryPlan([
      { sku: "50101001", name: "زيت ذرة" },
      { sku: "50101002", name: "سكر تمر" },
    ]);
    const node = plan.nodes.find((entry) => entry.level === "group");
    expect(node?.fallbackReason).toBe("tie");
    expect(node?.name).toBe("الزيت");
  });

  it("requires a manual name for a bucket without useful words", () => {
    const plan = buildProductCategoryPlan([{ sku: "60101001", name: "50 كجم × 1" }]);
    const errors = validateProductCategoryPlan(plan, [{ sku: "60101001", name: "50 كجم × 1" }]);
    expect(plan.nodes[0]?.name).toBe("غير مصنف");
    expect(errors.some((error) => error.includes("لم تُستخرج كلمة دالّة"))).toBe(true);
    const unchanged = {
      ...plan,
      nodes: plan.nodes.map((node) => ({ ...node, nameEdited: true })),
    };
    expect(
      validateProductCategoryPlan(unchanged, [{ sku: "60101001", name: "50 كجم × 1" }]),
    ).not.toEqual([]);
    const edited = {
      ...plan,
      nodes: plan.nodes.map((node) => ({
        ...node,
        name: node.level === "group" ? "مواد غذائية" : "مواد غذائية فرعية",
        nameEdited: true,
      })),
    };
    expect(validateProductCategoryPlan(edited, [{ sku: "60101001", name: "50 كجم × 1" }])).toEqual(
      [],
    );
  });

  it("converts Arabic and Persian SKU digits to numeric prefixes", () => {
    const arabic = buildProductCategoryPlan([{ sku: "١٠١٠١٠٠١", name: "قمح" }]);
    const persian = buildProductCategoryPlan([{ sku: "۱۰۱۰۱۰۰۲", name: "بر" }]);
    expect(arabic.nodes.some((node) => node.skuPrefix === "101")).toBe(true);
    expect(persian.nodes.some((node) => node.skuPrefix === "101")).toBe(true);
  });

  it("does not infer a numeric prefix from an alphanumeric SKU", () => {
    const plan = buildProductCategoryPlan([{ sku: "A-10101010", name: "قمح فاخر" }]);
    expect(plan.assignments).toEqual([]);
    expect(plan.nodes).toEqual([]);
    expect(plan.rowsWithoutSku).toBe(1);
  });

  it("keeps explicit categories out of inferred assignments", () => {
    const plan = buildProductCategoryPlan([
      { sku: "70101001", name: "قمح 50 ك", category: "حبوب" },
      { sku: "70101002", name: "بر 25 ك" },
    ]);
    expect(plan.explicitCategoryRows).toBe(1);
    expect(plan.assignments.map((entry) => entry.sku)).toEqual(["70101002"]);
  });

  it("supports one-level classification when the group level is disabled", () => {
    const settings: ProductCategoryInferenceSettings = {
      ...DEFAULT_PRODUCT_CATEGORY_SETTINGS,
      groupEnabled: false,
      subcategoryEnabled: true,
    };
    const plan = buildProductCategoryPlan(rows, settings);
    expect(
      plan.nodes.every((node) => node.level === "subcategory" && node.parentKey === null),
    ).toBe(true);
    expect(plan.nodes.some((node) => node.skuPrefix === "10101")).toBe(true);
  });

  it("rejects invalid prefix lengths before a plan can be approved", () => {
    const settings: ProductCategoryInferenceSettings = {
      ...DEFAULT_PRODUCT_CATEGORY_SETTINGS,
      groupPrefixLength: 5,
      subcategoryPrefixLength: 5,
    };
    const plan = buildProductCategoryPlan(rows, settings);
    expect(plan.errors).toContain("يجب أن تكون بادئة التصنيف الفرعي أطول من بادئة المجموعة.");
    expect(validateProductCategoryPlan(plan, rows)).not.toEqual([]);
  });

  it("reuses an existing category with the same hierarchy and name", () => {
    const existing: ExistingProductCategory[] = [
      { id: "group-101", name: "القمح", parent_id: null, sort_order: 101, sku_category_key: null },
    ];
    const plan = buildProductCategoryPlan(rows, DEFAULT_PRODUCT_CATEGORY_SETTINGS, existing);
    const group = plan.nodes.find((node) => node.key === "group:101");
    expect(group?.existingId).toBe("group-101");
    expect(group?.name).toBe("القمح");
  });

  it("blocks a persisted category identity when its parent path conflicts with the inferred hierarchy", () => {
    const existing: ExistingProductCategory[] = [
      {
        id: "group-101",
        name: "القمح",
        parent_id: null,
        sort_order: 101,
        sku_category_key: "group:101",
      },
      {
        id: "wrong-child",
        name: "القمح",
        parent_id: "different-parent",
        sort_order: 10101,
        sku_category_key: "group:101/subcategory:10101",
      },
    ];
    const plan = buildProductCategoryPlan(rows, DEFAULT_PRODUCT_CATEGORY_SETTINGS, existing);
    expect(plan.errors.some((error) => error.includes("مجموعة أب مختلفة"))).toBe(true);
    expect(validateProductCategoryPlan(plan, rows)).not.toEqual([]);
  });

  it("rejects an assignment whose SKU prefix does not match the selected category node", () => {
    const plan = buildProductCategoryPlan(rows);
    const tampered = {
      ...plan,
      assignments: plan.assignments.map((assignment) =>
        assignment.sku === "10101010"
          ? { ...assignment, nodeKey: "group:102" }
          : assignment,
      ),
    };
    expect(
      validateProductCategoryPlan(tampered, rows).some((error) => error.includes("لا يطابق بادئة التصنيف")),
    ).toBe(true);
  });

  it("does not reuse an unrelated root category as a new subgroup", () => {
    const existing: ExistingProductCategory[] = [
      {
        id: "manual-root",
        name: "القمح",
        parent_id: null,
        sort_order: 900,
        sku_category_key: null,
      },
    ];
    const products = [
      { sku: "80101001", name: "قمح 25 ك" },
      { sku: "80101002", name: "قمح 50 ك" },
      { sku: "80102001", name: "دقيق 25 ك" },
      { sku: "80102002", name: "دقيق 50 ك" },
      { sku: "80102003", name: "دقيق 10 ك" },
    ];
    const plan = buildProductCategoryPlan(products, DEFAULT_PRODUCT_CATEGORY_SETTINGS, existing);
    const child = plan.nodes.find((node) => node.key === "group:801/subcategory:80101");
    expect(child?.existingId).toBeUndefined();
    expect(child?.name).toContain("80101");
    expect(child?.parentKey).toBe("group:801");
  });
});
