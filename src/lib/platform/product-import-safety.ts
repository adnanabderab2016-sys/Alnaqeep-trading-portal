/**
 * Product import safety policy.
 *
 * Unknown stock is not zero, and a product must not become customer-visible
 * until stock and one positive base price are explicitly available.
 * Wholesale/retail overrides are optional and are managed by Pricing Engine.
 */
export const REQUIRED_BASE_PRICE_FIELD = "price_wholesale_wholesale" as const;

export type ProductImportRow = Record<string, unknown>;

export interface ExistingStockImportCheck {
  invalidRows: number;
  unknownSkus: string[];
}

export interface ExistingProductImportFlags {
  is_active: boolean;
  is_customer_visible: boolean;
}

/** يشترط SKU معروفًا وكمية صريحة غير سالبة لكل صف في ملف الأرصدة. */
export function validateExistingStockImport(
  rows: readonly ProductImportRow[],
  existingSkus: ReadonlySet<string>,
): ExistingStockImportCheck {
  let invalidRows = 0;
  const unknown = new Set<string>();
  for (const row of rows) {
    const rawSku = row.sku;
    const sku =
      typeof rawSku === "string" || typeof rawSku === "number" ? String(rawSku).trim() : "";
    const rawStock = row.stock;
    const normalizedStock = typeof rawStock === "string" ? rawStock.trim() : rawStock;
    const numericStock =
      typeof normalizedStock === "number" || typeof normalizedStock === "string"
        ? Number(normalizedStock)
        : Number.NaN;
    const validStock =
      normalizedStock !== "" &&
      normalizedStock != null &&
      Number.isFinite(numericStock) &&
      numericStock >= 0;
    if (!sku || !validStock) invalidRows += 1;
    if (sku && !existingSkus.has(sku)) unknown.add(sku);
  }
  return { invalidRows, unknownSkus: [...unknown].sort() };
}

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
  existingProducts: ReadonlyMap<string, ExistingProductImportFlags>,
): ProductImportSafetyResult {
  const stagedSkus: string[] = [];
  const readyToPublishSkus: string[] = [];
  let stockKnownCount = 0;

  const result = rows.map((row) => {
    const sku = String(row.sku ?? "").trim();
    const existingFlags = sku ? existingProducts.get(sku) : undefined;
    const isExisting = !!existingFlags;
    const stockKnown = hasKnownStock(row);
    if (stockKnown) stockKnownCount += 1;

    const withStockKnowledge: ProductImportRow = {
      ...row,
      // Preserve the current publication flags for existing products using
      // actual database booleans. Explicit NULL fails PostgreSQL NOT NULL
      // constraints before ON CONFLICT can apply COALESCE.
      stock_known: stockKnown ? true : isExisting ? null : false,
      is_active: row.is_active ?? existingFlags?.is_active ?? false,
      is_customer_visible: row.is_customer_visible ?? existingFlags?.is_customer_visible ?? false,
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
