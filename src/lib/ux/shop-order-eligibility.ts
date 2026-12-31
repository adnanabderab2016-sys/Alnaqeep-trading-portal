export interface ShopOrderEligibilityInput {
  stock_known: boolean | null | undefined;
  stock: number | null | undefined;
  is_customer_visible: boolean | null | undefined;
}

/** Never equate an unknown stock balance with zero. Pricing is validated again on the server. */
export function getShopOrderBlockReason(product: ShopOrderEligibilityInput): string | null {
  if (product.is_customer_visible !== true) {
    return "الصنف غير متاح للطلب حاليًا.";
  }
  if (product.stock_known !== true) {
    return "رصيد المخزون غير معتمد؛ لا يمكن إرسال طلب قبل اعتماده.";
  }
  if (!Number.isFinite(Number(product.stock)) || Number(product.stock) <= 0) {
    return "الصنف غير متوفر حاليًا.";
  }
  return null;
}
