import { describe, expect, it } from "vitest";
import {
  getMaxOrderableQuantity,
  getShopOrderBlockReason,
  hasOrderableStock,
} from "./shop-order-eligibility";

describe("customer shop order eligibility", () => {
  it("blocks unknown stock even when the numeric stock field is positive", () => {
    expect(
      getShopOrderBlockReason({ stock_known: false, stock: 86, is_customer_visible: true }),
    ).toContain("غير معتمد");
  });

  it("blocks fractional stock below one whole sale unit", () => {
    expect(hasOrderableStock({ stock_known: true, stock: 0.75 })).toBe(false);
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 0.75, is_customer_visible: true }),
    ).toContain("كمية كاملة");
  });

  it("allows only the whole-unit portion of a fractional balance", () => {
    expect(hasOrderableStock({ stock_known: true, stock: 20.75 })).toBe(true);
    expect(getMaxOrderableQuantity(20.75)).toBe(20);
    expect(getMaxOrderableQuantity(1.4)).toBe(1);
    expect(getMaxOrderableQuantity(0.025)).toBe(0);
    expect(getMaxOrderableQuantity(0.999999)).toBe(0);
  });

  it("blocks a confirmed zero balance", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 0, is_customer_visible: true }),
    ).toContain("غير متوفر");
  });

  it("blocks customer-hidden products in the same way as the order RPC", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 12, is_customer_visible: false }),
    ).toContain("غير متاح");
  });

  it("allows known, customer-visible stock and leaves price resolution to the server", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 12, is_customer_visible: true }),
    ).toBeNull();
  });
});
