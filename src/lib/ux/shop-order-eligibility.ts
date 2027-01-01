export interface ShopOrderEligibilityInput {
  stock_known: boolean | null | undefined;
  stock: number | null | undefined;
  is_customer_visible: boolean | null | undefined;
}

/** Maximum whole units the customer may request from a verified balance. */
export function getMaxOrderableQuantity(stock: number | string | null | undefined): number {
  const value = Number(stock);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.max(0, Math.floor(value));
}

/** Only verified stock that can cover at least one full sale unit is orderable. */
export function hasOrderableStock(
  product: Pick<ShopOrderEligibilityInput, "stock_known" | "stock">,
): boolean {
  return product.stock_known === true && getMaxOrderableQuantity(product.stock) > 0;
}

/** Never equate an unknown balance with zero. The server repeats this check transactionally. */
export function getShopOrderBlockReason(product: ShopOrderEligibilityInput): string | null {
  if (product.is_customer_visible !== true) {
    return "الصنف غير متاح للطلب حاليًا.";
  }
  if (product.stock_known !== true) {
    return "رصيد المخزون غير معتمد؛ لا يمكن إرسال طلب قبل اعتماده.";
  }
  const stock = Number(product.stock);
  if (!Number.isFinite(stock) || stock <= 0) {
    return "الصنف غير متوفر حالياً.";
  }
  if (getMaxOrderableQuantity(stock) <= 0) {
    return "لا توجد كمية كاملة متاحة للطلب حاليًا.";
  }
  return null;
}
