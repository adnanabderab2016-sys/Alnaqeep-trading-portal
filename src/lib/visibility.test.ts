import { describe, expect, it } from "vitest";
import { filterVisible, type VisibilitySettings } from "./visibility";

const minimumStock: VisibilitySettings = {
  use_min_stock: true,
  min_stock: 10,
  use_whitelist: false,
};

describe("customer product visibility", () => {
  it("does not treat unknown numeric stock as zero or apply a numeric stock threshold", () => {
    const products = [
      { id: "unknown-zero", stock: 0, stock_known: false, is_customer_visible: true },
      { id: "unknown-positive", stock: 86, stock_known: false, is_customer_visible: true },
      { id: "known-low", stock: 2, stock_known: true, is_customer_visible: true },
      { id: "known-enough", stock: 12, stock_known: true, is_customer_visible: true },
    ];

    expect(filterVisible(products, minimumStock).map((product) => product.id)).toEqual([
      "unknown-zero",
      "unknown-positive",
      "known-enough",
    ]);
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
          { id: "visible", stock: 0, stock_known: false, is_customer_visible: true },
          { id: "hidden", stock: 20, stock_known: true, is_customer_visible: false },
        ],
        settings,
      ).map((product) => product.id),
    ).toEqual(["visible"]);
  });

  it("applies minimum stock only when stock is verified", () => {
    expect(
      filterVisible(
        [
          { id: "known", stock: 5, stock_known: true },
          { id: "unknown", stock: 5, stock_known: false },
        ],
        minimumStock,
      ).map((product) => product.id),
    ).toEqual(["unknown"]);
  });
});
