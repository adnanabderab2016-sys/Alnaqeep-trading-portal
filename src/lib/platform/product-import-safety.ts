/**
 * Product import safety policy.
 *
 * Unknown stock is not zero, and a product must not become customer-visible
 * until stock and one positive base price are explicitly available.
 * Wholesale/retail overrides are optional and are managed by Pricing Engine.
 */
export const REQUIRED_BASE_PRICE_FIELD = "price_wholesale_wholesale" as const;

export type ProductImportRow = Record<string, unknown>;

export interface ProductImportSafetyResult {
  rows: ProductImportRow[];
  stagedSkus: string[];
  readyToPublishSkus: string[];
  stockKnownCount: number;
}

function hasKnownStock(row: ProductImportRow): boolean {
  if (!Object.prototype.hasOwnProperty.call(row, "stock")) return false;
  const value = row.stock;
  if (value === null || value === undefined || value === "") return false;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0;
}

function hasValidBasePrice(row: ProductImportRow): boolean {
  const value = row[REQUIRED_BASE_PRICE_FIELD];
  if (value === null || value === undefined || value === "") return false;
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0;
}

/**
 * Existing catalog products retain their current active/visibility flags.
 * New products lacking stock or a positive base price are inserted as hidden drafts.
 * stock_known is explicit for new products and becomes true for any existing
 * product whose stock is actually present in this import.
 */
export function stageUnsafeNewProducts(
  rows: readonly ProductImportRow[],
  existingSkus: ReadonlySet<string>,
): ProductImportSafetyResult {
  const stagedSkus: string[] = [];
  const readyToPublishSkus: string[] = [];
  let stockKnownCount = 0;

  const result = rows.map((row) => {
    const sku = String(row.sku ?? "").trim();
    const isExisting = sku.length > 0 && existingSkus.has(sku);
    const stockKnown = hasKnownStock(row);
    if (stockKnown) stockKnownCount += 1;

    const withStockKnowledge: ProductImportRow = {
      ...row,
      // Explicit nulls keep the JSON record shape stable for mixed existing/new
      // rows while COALESCE preserves the stored value for existing products.
      stock_known: stockKnown ? true : isExisting ? null : false,
      is_active: isExisting ? (row.is_active ?? null) : false,
      is_customer_visible: isExisting ? (row.is_customer_visible ?? null) : false,
    };

    // Never hide or deactivate an existing product because the import omitted
    // fields that were not present in the source workbook. However, a previously
    // hidden draft becomes eligible for publication once this import supplies
    // both verified stock and a positive base price.
    if (isExisting) {
      if (stockKnown && hasValidBasePrice(row) && sku) readyToPublishSkus.push(sku);
      return withStockKnowledge;
    }

    const commerciallyComplete = stockKnown && hasValidBasePrice(row);
    if (commerciallyComplete && sku) readyToPublishSkus.push(sku);
    else if (sku) stagedSkus.push(sku);

    // Every new row is written hidden first. Products are published only after a follow-up read verifies the persisted base price row.
    return withStockKnowledge;
  });

  return {
    rows: result,
    stagedSkus: Array.from(new Set(stagedSkus)),
    readyToPublishSkus: Array.from(new Set(readyToPublishSkus)),
    stockKnownCount,
  };
}
