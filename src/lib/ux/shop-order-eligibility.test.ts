import { describe, expect, it } from "vitest";
import { getShopOrderBlockReason } from "./shop-order-eligibility";

describe("customer shop order eligibility", () => {
  it("blocks unknown stock even when the numeric stock field is positive", () => {
    expect(
      getShopOrderBlockReason({ stock_known: false, stock: 86 }),
    ).toContain("غير معتمد");
  });

  it("blocks a confirmed zero balance", () => {
    expect(
      getShopOrderBlockReason({ stock_known: true, stock: 0 }),
    ).toContain("غير متوفر");
  });

  it("allows known positive stock and leaves the authoritative price check to the server", () => {
    expect(getShopOrderBlockReason({ stock_known: true, stock: 12 })).toBeNull();
  });
});
