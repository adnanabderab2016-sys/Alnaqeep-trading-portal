import { describe, expect, it } from "vitest";
import { getShopOrderBlockReason } from "./shop-order-eligibility";

describe("customer shop order eligibility", () => {
  it("blocks unknown stock even when the numeric stock field is positive", () => {
    expect(
      getShopOrderBlockReason({ stock_known: false, stock: 86, sellPrice: 100 }),
    ).toContain("غير معتمد");
  });

  it("blocks a confirmed zero balance", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 0, sellPrice: 100 }),
    ).toContain("غير متوفر");
  });

  it("blocks products without a valid customer price", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 12, sellPrice: 0 }),
    ).toContain("سعر الصنف غير معتمد");
  });

  it("allows only known positive stock with a positive customer-visible price", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 12, sellPrice: 2400 }),
    ).toBeNull();
  });
});
