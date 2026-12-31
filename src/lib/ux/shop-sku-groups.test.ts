import { describe, expect, it } from "vitest";
import { buildShopSkuGroups, belongsToShopSkuGroup, shopSkuGroupPrefix } from "./shop-sku-groups";

describe("shop main SKU groups", () => {
  const products = [
    { sku: "10101001", name: "قمح استرالي فاخر 50 كجم" },
    { sku: "10102001", name: "بر استرالي 25 ك" },
    { sku: "10103001", name: "جشوش 10 كجم" },
    { sku: "10201001", name: "دقيق فاخر 50 كجم" },
  ];

  it("groups every subcategory under the same first-three-digit main group", () => {
    const groups = buildShopSkuGroups(products);
    const wheat = groups.find((group) => group.prefix === "101");
    expect(wheat).toMatchObject({ name: "القمح", productCount: 3 });
    expect(belongsToShopSkuGroup("10101001", "101")).toBe(true);
    expect(belongsToShopSkuGroup("10102001", "101")).toBe(true);
    expect(belongsToShopSkuGroup("10103001", "101")).toBe(true);
    expect(belongsToShopSkuGroup("10201001", "101")).toBe(false);
  });

  it("uses the saved root group label when one is already defined", () => {
    const groups = buildShopSkuGroups(products, [
      {
        id: "saved-group-101",
        name: "الحبوب",
        parent_id: null,
        sort_order: 101,
        sku_prefix: "101",
        sku_category_key: "group:101",
      },
    ]);
    expect(groups.find((group) => group.prefix === "101")?.name).toBe("الحبوب");
  });

  it("normalizes Arabic/Persian digits and rejects non-numeric SKU codes", () => {
    expect(shopSkuGroupPrefix("١٠١٠١٠٠١")).toBe("101");
    expect(shopSkuGroupPrefix("۱۰۱۰۲۰۰۱")).toBe("101");
    expect(shopSkuGroupPrefix("A-10101001")).toBeNull();
    expect(shopSkuGroupPrefix("10")).toBeNull();
  });
});
