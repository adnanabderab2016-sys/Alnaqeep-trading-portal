import { describe, expect, it } from "vitest";
import { getShopOrderBlockReason } from "./shop-order-eligibility";

describe("customer shop order eligibility", () => {
  it("blocks unknown stock even when the numeric stock field is positive", () => {
    expect(
      getShopOrderBlockReason({ stock_known: false, stock: 86, is_customer_visible: true }),
    ).toContain("غير معتمد");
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
