import { normalizeKey } from "./fields";
import { matchPriceImportSkusToExistingProducts } from "./product-prices";

export interface ExistingStockProduct {
  id: string;
  sku: string | null;
  unit: string | null;
}

export interface StockUnitSelection {
  rows: Array<Record<string, unknown> & { sku: string; stock: number }>;
  productIdsBySku: Map<string, string>;
  skippedRows: Array<{
    sku: string;
    row: number;
    sourceUnit: string;
    catalogUnit: string;
  }>;
  fractionalRows: number;
  orderableProducts: number;
  belowOneUnitProducts: number;
}

/** Parse an explicit non-negative stock value without inventing missing balances. */
export function parseVerifiedStockQuantity(balance: unknown, quantity: unknown): number | null {
  const raw = balance !== null && balance !== undefined && balance !== "" ? balance : quantity;
  if (raw === null || raw === undefined || raw === "") return null;

  let parsed: number;
  if (typeof raw === "number") {
    parsed = raw;
  } else {
    const normalized = String(raw).replace(/[,،\\s]/g, "");
    if (!/^-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)$/.test(normalized)) return null;
    parsed = Number(normalized);
  }

  if (!Number.isFinite(parsed) || parsed < 0) return null;
  const scaled = parsed * 1000;
  const nearestMilliUnit = Math.round(scaled);
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(scaled)) * 8;
  if (!Number.isSafeInteger(nearestMilliUnit) || Math.abs(scaled - nearestMilliUnit) > tolerance) {
    return null;
  }
  return nearestMilliUnit / 1000;
}

/**
 * Select the single stock row whose unit exactly matches the existing catalog.
 * Alternative package rows are reported, never summed or converted.
 */
export function selectStockRowsForCatalogUnit(
  rows: readonly Record<string, unknown>[],
  products: readonly ExistingStockProduct[],
): StockUnitSelection {
  const requestedSkus = [
    ...new Set(rows.map((row) => String(row.sku ?? "").trim()).filter(Boolean)),
  ];
  if (!requestedSkus.length) {
    throw new Error("ملف أرصدة المخزون لا يحتوي على أرقام أصناف صالحة.");
  }
  if (rows.some((row) => !Object.prototype.hasOwnProperty.call(row, "unit"))) {
    throw new Error("يلزم عمود الوحدة لمطابقة أرصدة المخزون مع وحدة الصنف المسجلة.");
  }

  const { productIdsBySku, missingSkus } = matchPriceImportSkusToExistingProducts(
    requestedSkus,
    products,
  );
  if (missingSkus.length) {
    throw new Error(
      `أرقام الأصناف غير الموجودة في الكتالوج (${missingSkus.length}): ${missingSkus
        .slice(0, 20)
        .join("، ")}؛ لم تُعتمد أي أرصدة.`,
    );
  }

  const productsById = new Map(products.map((product) => [product.id, product]));
  const selectedRows: StockUnitSelection["rows"] = [];
  const skippedRows: StockUnitSelection["skippedRows"] = [];
  const selectedCountBySku = new Map<string, number>();

  rows.forEach((row, index) => {
    const sku = String(row.sku ?? "").trim();
    const productId = productIdsBySku.get(sku);
    const product = productId ? productsById.get(productId) : undefined;
    const sourceUnit = String(row.unit ?? "").trim();
    const catalogUnit = String(product?.unit ?? "").trim();
    const sourceUnitKey = normalizeKey(sourceUnit);
    const catalogUnitKey = normalizeKey(catalogUnit);
    const rawRowNumber = Number(row.__sourceRowNumber);
    const rowNumber =
      Number.isSafeInteger(rawRowNumber) && rawRowNumber > 0 ? rawRowNumber : index + 2;
    const stock = parseVerifiedStockQuantity(row.stock, undefined);

    if (!product || !sourceUnitKey || !catalogUnitKey) {
      throw new Error(
        `تعذر مطابقة وحدة الصنف ${sku || "بدون رقم"} في صف الملف ${rowNumber} مع وحدة الكتالوج؛ أوقفنا الدفعة دون حفظ.`,
      );
    }
    if (stock === null) {
      throw new Error(
        `رصيد الصنف ${sku} في صف الملف ${rowNumber} مفقود أو سالب أو يتجاوز 3 منازل عشرية؛ لم تُعتمد أي أرصدة.`,
      );
    }

    if (sourceUnitKey !== catalogUnitKey) {
      skippedRows.push({ sku, row: rowNumber, sourceUnit, catalogUnit });
      return;
    }

    const count = (selectedCountBySku.get(sku) ?? 0) + 1;
    selectedCountBySku.set(sku, count);
    if (count > 1) {
      throw new Error(
        `يوجد أكثر من صف مخزون واحد للوحدة المسجلة للصنف ${sku}؛ أوقفنا الدفعة لتجنب جمع أو استبدال أرصدة مكررة.`,
      );
    }
    selectedRows.push({ ...row, sku, stock });
  });

  const missingUnitMatches = requestedSkus.filter((sku) => !selectedCountBySku.has(sku));
  if (missingUnitMatches.length) {
    throw new Error(
      `لا يوجد صف مخزون يطابق وحدة الصنف المسجلة لعدد ${missingUnitMatches.length} أصناف (${missingUnitMatches
        .slice(0, 12)
        .join("، ")}). لم تُعتمد أي أرصدة.`,
    );
  }

  const fractionalRows = selectedRows.filter((row) => !Number.isInteger(row.stock)).length;
  const orderableProducts = selectedRows.filter(
    (row) => Math.floor(row.stock + 0.000001) >= 1,
  ).length;

  return {
    rows: selectedRows,
    productIdsBySku,
    skippedRows,
    fractionalRows,
    orderableProducts,
    belowOneUnitProducts: selectedRows.length - orderableProducts,
  };
}
