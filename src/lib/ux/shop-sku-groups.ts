import {
  buildProductCategoryPlan,
  DEFAULT_PRODUCT_CATEGORY_SETTINGS,
  skuDigits,
  type ExistingProductCategory,
} from "@/lib/platform/product-category-inference";

export interface ShopSkuProduct {
  sku: string | null | undefined;
  name: string;
}

export interface ShopSkuGroup {
  id: string;
  name: string;
  prefix: string;
  productCount: number;
  sort_order: number;
}

export function shopSkuGroupPrefix(value: unknown): string | null {
  const digits = skuDigits(value);
  return digits.length >= 3 ? digits.slice(0, 3) : null;
}

export function buildShopSkuGroups(
  products: readonly ShopSkuProduct[],
  existingCategories: readonly ExistingProductCategory[] = [],
): ShopSkuGroup[] {
  const unique = new Map<string, { sku: string; name: string }>();
  for (const product of products) {
    const sku = String(product.sku ?? "").trim();
    if (!sku || !shopSkuGroupPrefix(sku) || unique.has(sku)) continue;
    unique.set(sku, { sku, name: String(product.name ?? "").trim() });
  }

  const settings = {
    ...DEFAULT_PRODUCT_CATEGORY_SETTINGS,
    enabled: true,
    groupEnabled: true,
    groupPrefixLength: 3,
    subcategoryEnabled: false,
    subcategoryPrefixLength: 5,
  };
  const plan = buildProductCategoryPlan([...unique.values()], settings, existingCategories);

  return plan.nodes
    .filter((node) => node.level === "group")
    .map((node) => {
      const savedRoot = existingCategories.find(
        (category) =>
          !category.parent_id &&
          (category.sku_prefix === node.skuPrefix || category.sku_category_key === node.key),
      );
      const inferredName =
        node.fallbackReason === "no_signal" && !node.existingId
          ? "مجموعة " + node.skuPrefix
          : node.name;
      return {
        id: node.key,
        name: savedRoot?.name ?? inferredName,
        prefix: node.skuPrefix,
        productCount: node.productCount,
        sort_order: Number(node.skuPrefix),
      };
    })
    .sort((a, b) => a.sort_order - b.sort_order || a.prefix.localeCompare(b.prefix));
}

export function belongsToShopSkuGroup(sku: unknown, prefix: string): boolean {
  return shopSkuGroupPrefix(sku) === prefix;
}
