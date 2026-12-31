export interface ShopOrderEligibilityInput {
  stock_known: boolean | null | undefined;
  stock: number | null | undefined;
  sellPrice: number | null | undefined;
}

/** Never equate unknown stock with zero or allow a cart without a valid price. */
export function getShopOrderBlockReason(
  product: ShopOrderEligibilityInput,
): string | null {
  if (product.stock_known !== true) {
    return "رصيد المخزون غير معتمد؛ لا يمكن إرسال طلب قبل اعتماده.";
  }
  if (!Number.isFinite(Number(product.stock)) || Number(product.stock) <= 0) {
    return "الصنف غير متوفر حاليًا.";
  }
  if (!Number.isFinite(Number(product.sellPrice)) || Number(product.sellPrice) <= 0) {
    return "سعر الصنف غير معتمد لهذه الفئة بعد.";
  }
  return null;
}
