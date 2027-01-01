import { describe, expect, it } from "vitest";
import { filterVisible, type VisibilitySettings } from "./visibility";

const minimumStock: VisibilitySettings = {
  use_min_stock: true,
  min_stock: 10,
  use_whitelist: false,
};

describe("customer product visibility", () => {
  it("shows only verified positive balances with at least one whole sale unit", () => {
    const products = [
      { id: "unknown-zero", stock: 0, stock_known: false, is_customer_visible: true },
      { id: "unknown-positive", stock: 86, stock_known: false, is_customer_visible: true },
      { id: "known-zero", stock: 0, stock_known: true, is_customer_visible: true },
      { id: "known-fraction-only", stock: 0.75, stock_known: true, is_customer_visible: true },
      { id: "known-low", stock: 2, stock_known: true, is_customer_visible: true },
      { id: "known-enough", stock: 12, stock_known: true, is_customer_visible: true },
    ];

    expect(filterVisible(products, minimumStock).map((product) => product.id)).toEqual([
      "known-low",
      "known-enough",
    ]);
  });

  it("always hides unpublished products even when the optional whitelist is disabled", () => {
    expect(
      filterVisible(
        [
          { id: "published", stock: 7, stock_known: true, is_customer_visible: true },
          { id: "unpublished", stock: 70, stock_known: true, is_customer_visible: false },
        ],
        { use_min_stock: false, min_stock: 0, use_whitelist: false },
      ).map((product) => product.id),
    ).toEqual(["published"]);
  });

  it("continues to respect the explicit customer whitelist", () => {
    const settings: VisibilitySettings = {
      use_min_stock: false,
      min_stock: 0,
      use_whitelist: true,
    };
    expect(
      filterVisible(
        [
          { id: "visible", stock: 20, stock_known: true, is_customer_visible: true },
          { id: "hidden", stock: 20, stock_known: true, is_customer_visible: false },
        ],
        settings,
      ).map((product) => product.id),
    ).toEqual(["visible"]);
  });

  it("does not hide positive stock because of an optional minimum threshold", () => {
    expect(
      filterVisible(
        [
          { id: "known-below-minimum", stock: 5, stock_known: true, is_customer_visible: true },
          { id: "known-at-minimum", stock: 10, stock_known: true, is_customer_visible: true },
          { id: "unknown-positive", stock: 50, stock_known: false, is_customer_visible: true },
        ],
        minimumStock,
      ).map((product) => product.id),
    ).toEqual(["known-at-minimum"]);
  });
});
