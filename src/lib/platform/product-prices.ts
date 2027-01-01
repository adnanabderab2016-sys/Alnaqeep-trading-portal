import type { SupabaseClient } from "@supabase/supabase-js";
import type { Tier } from "@/hooks/use-auth";
import type { Database } from "@/integrations/supabase/types";
import type { ImportJobResult } from "@/lib/import-upsert";
import { coerceValue, normalizeKey } from "./fields";

export type ProductPriceRow = {
  product_id: string;
  tier: Tier;
  price: number;
  /** Optimistic concurrency baseline passed to the atomic pricing RPC. */
  old_price?: number;
};

export type ProductPriceInput = {
  sku: string;
  tier: Tier;
  price: number;
};

const SALE_PRICE_FIELDS = ["price_wholesale_wholesale", "price_wholesale", "price_retail"] as const;

export function hasExplicitSalePrice(row: Readonly<Record<string, unknown>>): boolean {
  return SALE_PRICE_FIELDS.some((field) => {
    const value = row[field];
    if (value === null || value === undefined || value === "") return false;
    const price = coerceValue(field, value);
    return typeof price === "number" && Number.isFinite(price) && price > 0;
  });
}

export function hasOnlyZeroSalePrice(row: Readonly<Record<string, unknown>>): boolean {
  const supplied = SALE_PRICE_FIELDS.map((field) => ({ field, value: row[field] })).filter(
    ({ value }) =>
      value !== null &&
      value !== undefined &&
      value !== "" &&
      !(typeof value === "string" && value.trim() === ""),
  );
  if (supplied.length === 0) return false;
  return supplied.every(({ field, value }) => coerceValue(field, value) === 0);
}

export type ZeroPriceImportCell = {
  sku: string;
  row: number;
  field: string;
  tier: Tier;
  label: string;
  raw: string;
};

export type ProductPriceImportPlan = {
  inputs: ProductPriceInput[];
  zeroPriceCells: ZeroPriceImportCell[];
};

export function findZeroPriceImportCells(
  rows: readonly Record<string, unknown>[],
): ZeroPriceImportCell[] {
  const cells: ZeroPriceImportCell[] = [];
  for (const [rowIndex, row] of rows.entries()) {
    for (const source of PRICE_SOURCE_FIELDS) {
      const raw = row[source.field];
      if (
        raw === null ||
        raw === undefined ||
        raw === "" ||
        (typeof raw === "string" && raw.trim() === "")
      ) {
        continue;
      }
      if (coerceValue(source.field, raw) !== 0) continue;
      cells.push({
        sku: String(row.sku ?? "").trim() || "بدون رقم صنف",
        row: rowIndex + 2,
        field: source.field,
        tier: source.tier,
        label: source.label,
        raw: String(raw).slice(0, 48),
      });
    }
  }
  return cells;
}

export type ExistingProductIdentity = {
  id: string;
  sku: string | null;
  unit?: string | null;
};

export type CatalogUnitPriceSelection = {
  rows: Record<string, unknown>[];
  productIdsBySku: Map<string, string>;
  skippedRows: Array<{
    sku: string;
    row: number;
    sourceUnit: string;
    catalogUnit: string;
  }>;
};

/**
 * For a unit-aware price workbook, keep only the row whose sale unit is the
 * unit already registered on the existing product. Other package rows are
 * reported and ignored; prices are never converted or inferred.
 */
export function selectPriceRowsForCatalogUnit(
  rows: readonly Record<string, unknown>[],
  products: readonly ExistingProductIdentity[],
): CatalogUnitPriceSelection {
  const requestedSkus = [
    ...new Set(rows.map((row) => String(row.sku ?? "").trim()).filter(Boolean)),
  ];
  const { productIdsBySku, missingSkus } = matchPriceImportSkusToExistingProducts(
    requestedSkus,
    products,
  );
  if (missingSkus.length) {
    throw new Error(
      `أرقام الأصناف غير الموجودة في الكتالوج (${missingSkus.length}): ${missingSkus
        .slice(0, 20)
        .join("، ")}؛ لم تُعتمد أي أسعار.`,
    );
  }

  // Legacy price files without a unit column remain supported. They still
  // require an unambiguous SKU and conflicting repeated prices are rejected
  // later by buildProductPriceImportPlan.
  const unitColumnMapped = rows.some((row) =>
    Object.prototype.hasOwnProperty.call(row, "unit"),
  );
  if (!unitColumnMapped) {
    return { rows: [...rows], productIdsBySku, skippedRows: [] };
  }

  const productsById = new Map(products.map((product) => [product.id, product]));
  const selectedRows: Record<string, unknown>[] = [];
  const skippedRows: CatalogUnitPriceSelection["skippedRows"] = [];
  const matchedSkus = new Set<string>();

  rows.forEach((row, index) => {
    const sku = String(row.sku ?? "").trim();
    const productId = productIdsBySku.get(sku);
    const product = productId ? productsById.get(productId) : undefined;
    const sourceUnit = String(row.unit ?? "").trim();
    const catalogUnit = String(product?.unit ?? "").trim();
    const sourceUnitKey = normalizeKey(sourceUnit);
    const catalogUnitKey = normalizeKey(catalogUnit);
    const rowNumberValue = Number(row.__sourceRowNumber);
    const rowNumber = Number.isSafeInteger(rowNumberValue) && rowNumberValue > 0
      ? rowNumberValue
      : index + 2;

    if (!product || !catalogUnitKey || !sourceUnitKey) {
      throw new Error(
        `تعذر مطابقة وحدة الصنف ${sku || "بدون رقم"} في صف الملف ${rowNumber} مع وحدة الكتالوج؛ أوقفنا الدفعة دون حفظ.`,
      );
    }

    if (sourceUnitKey === catalogUnitKey) {
      selectedRows.push(row);
      matchedSkus.add(sku);
      return;
    }

    skippedRows.push({ sku, row: rowNumber, sourceUnit, catalogUnit });
  });

  const missingUnitMatches = requestedSkus.filter((sku) => !matchedSkus.has(sku));
  if (missingUnitMatches.length) {
    const examples = missingUnitMatches.slice(0, 8).join("، ");
    throw new Error(
      `لا يوجد صف في الملف يطابق وحدة الصنف المسجلة لعدد ${missingUnitMatches.length} أصناف (${examples}). لم تُعتمد أي أسعار؛ راجع وحدات هذه الأصناف قبل المحاولة.`,
    );
  }

  return { rows: selectedRows, productIdsBySku, skippedRows };
}

/** Match every requested SKU to one active existing product; unresolved or ambiguous identities fail closed. */
export function matchPriceImportSkusToExistingProducts(
  requestedSkus: readonly string[],
  products: readonly ExistingProductIdentity[],
): { productIdsBySku: Map<string, string>; missingSkus: string[] } {
  const exact = new Map<string, string>();
  const normalized = new Map<string, string>();
  const ambiguous = new Set<string>();

  for (const product of products) {
    const sku = String(product.sku ?? "").trim();
    if (!sku) continue;
    const previousExact = exact.get(sku);
    if (previousExact && previousExact !== product.id) {
      throw new Error(`رقم الصنف «${sku}» غير فريد في الكتالوج؛ أوقفنا استيراد الأسعار.`);
    }
    exact.set(sku, product.id);

    const key = normalizeKey(sku);
    if (!key) continue;
    const previous = normalized.get(key);
    if (previous && previous !== product.id) ambiguous.add(key);
    else normalized.set(key, product.id);
  }

  const productIdsBySku = new Map<string, string>();
  const missingSkus: string[] = [];
  for (const rawSku of requestedSkus) {
    const sku = String(rawSku).trim();
    if (!sku || productIdsBySku.has(sku)) continue;
    const exactId = exact.get(sku);
    if (exactId) {
      productIdsBySku.set(sku, exactId);
      continue;
    }
    const key = normalizeKey(sku);
    const normalizedId = key && !ambiguous.has(key) ? normalized.get(key) : undefined;
    if (normalizedId) productIdsBySku.set(sku, normalizedId);
    else missingSkus.push(sku);
  }

  return { productIdsBySku, missingSkus };
}

export type EffectiveTierPriceState = {
  prices: Record<Tier, number>;
  explicitPrices: Record<Tier, boolean>;
};

/** Missing wholesale/retail rows inherit the canonical base without being persisted as overrides. */
export function resolveEffectiveTierPrices(
  rows: readonly { tier: Tier; price: number | string | null | undefined }[],
): EffectiveTierPriceState {
  const prices: Record<Tier, number> = { wholesale_wholesale: 0, wholesale: 0, retail: 0 };
  const explicitPrices: Record<Tier, boolean> = {
    wholesale_wholesale: false,
    wholesale: false,
    retail: false,
  };
  for (const row of rows) {
    const value = Number(row.price);
    prices[row.tier] = Number.isFinite(value) ? value : 0;
    explicitPrices[row.tier] = true;
  }
  const base = prices.wholesale_wholesale;
  if (!explicitPrices.wholesale) prices.wholesale = base;
  if (!explicitPrices.retail) prices.retail = base;
  return { prices, explicitPrices };
}

const PRICE_SOURCE_FIELDS: ReadonlyArray<{
  field: string;
  tier: Tier;
  label: string;
}> = [
  { field: "price_wholesale_wholesale", tier: "wholesale_wholesale", label: "السعر الأساسي" },
  { field: "price_wholesale", tier: "wholesale", label: "سعر الجملة" },
  { field: "price_retail", tier: "retail", label: "سعر التجزئة" },
];

/**
 * Persist only explicitly mapped price rows. A generic source column named
 * "السعر" is mapped to the base tier (wholesale_wholesale); wholesale/retail
 * are derived later by the Pricing Engine, never copied from a single source value.
 */
export function buildProductPriceImportPlan(
  rows: readonly Record<string, unknown>[],
): ProductPriceImportPlan {
  const inputs: ProductPriceInput[] = [];
  const zeroPriceCells: ZeroPriceImportCell[] = [];
  const seenPrices = new Map<string, { price: number; row: number }>();

  for (const [rowIndex, row] of rows.entries()) {
    for (const source of PRICE_SOURCE_FIELDS) {
      const raw = row[source.field];
      if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
        continue;
      }

      const sourceRowValue = Number(row.__sourceRowNumber);
      const sourceRow =
        Number.isSafeInteger(sourceRowValue) && sourceRowValue > 0 ? sourceRowValue : rowIndex + 2;
      const sku = String(row.sku ?? "").trim();
      if (!sku) {
        throw new Error(
          `لا يمكن اعتماد ${source.label} في صف الملف ${sourceRow} بدون رقم صنف مطابق.`,
        );
      }

      const coerced = coerceValue(source.field, raw);
      const parsedPrice =
        typeof coerced === "number" ? coerced : coerced == null ? Number.NaN : Number(coerced);
      const scaledPrice = parsedPrice * 100;
      const nearestCent = Math.round(scaledPrice);
      const precisionTolerance = Number.EPSILON * Math.max(1, Math.abs(scaledPrice)) * 8;
      const hasAtMostTwoDecimalPlaces =
        Number.isFinite(scaledPrice) &&
        Number.isSafeInteger(nearestCent) &&
        Math.abs(scaledPrice - nearestCent) <= precisionTolerance;
      const price =
        Number.isFinite(parsedPrice) && hasAtMostTwoDecimalPlaces
          ? Math.round((parsedPrice + Number.EPSILON) * 100) / 100
          : Number.NaN;
      if (!Number.isFinite(price) || price < 0) {
        const rawPreview = String(raw)
          .replace(/[\r\n\t]+/g, " ")
          .slice(0, 48);
        throw new Error(
          `قيمة ${source.label} «${rawPreview}» للصنف ${sku} في صف الملف ${sourceRow} غير صالحة؛ يجب ألا تكون سالبة وبحد أقصى منزلتين عشريتين.`,
        );
      }

      // الصفر في ملف الأسعار يعني أن هذا المستوى غير مسعّر، وليس سعراً للبيع.
      // نستبعده دون كتابة صفر أو حذف سعر موجود، مع إظهاره للمستخدم في المعاينة والنتيجة.
      if (price === 0) {
        zeroPriceCells.push({
          sku,
          row: sourceRow,
          field: source.field,
          tier: source.tier,
          label: source.label,
          raw: String(raw).slice(0, 48),
        });
        continue;
      }

      const key = `${sku}::${source.tier}`;
      const prior = seenPrices.get(key);
      if (prior) {
        if (Math.abs(prior.price - price) > 0.000001) {
          throw new Error(
            `تكرر سعر ${source.label} للصنف ${sku} بقيمتين مختلفتين في صفّي الملف ${prior.row} و${sourceRow}؛ صحّح التكرار قبل الاعتماد.`,
          );
        }
        continue;
      }
      seenPrices.set(key, { price, row: sourceRow });
      inputs.push({ sku, tier: source.tier, price });
    }
  }

  return { inputs, zeroPriceCells };
}

export function buildProductPriceInputs(
  rows: readonly Record<string, unknown>[],
): ProductPriceInput[] {
  return buildProductPriceImportPlan(rows).inputs;
}

/** Resolve each explicit SKU/tier price to the saved product id; never drop silently. */
export type CurrentProductPriceState = {
  product_id: string;
  tier: string;
  price: number | string;
  is_locked?: boolean | null;
};

export type ProductPriceChangePartition = {
  changedRows: ProductPriceRow[];
  unchangedRows: ProductPriceRow[];
};

/**
 * Avoid duplicate price-change entries when an import has already saved the
 * same values. Locked prices are accepted only when the requested value is
 * already present; a real change to a locked price fails closed.
 */
export function partitionProductPriceChanges(
  expected: readonly ProductPriceRow[],
  current: readonly CurrentProductPriceState[],
): ProductPriceChangePartition {
  const currentByKey = new Map(
    current.map((row) => [
      `${row.product_id}::${row.tier}`,
      { price: Number(row.price), isLocked: row.is_locked === true },
    ]),
  );
  const changedRows: ProductPriceRow[] = [];
  const unchangedRows: ProductPriceRow[] = [];

  for (const row of expected) {
    const saved = currentByKey.get(`${row.product_id}::${row.tier}`);
    const savedPrice = saved?.price;
    const isSame =
      saved !== undefined &&
      Number.isFinite(saved.price) &&
      Math.abs(saved.price - Number(row.price)) <= 0.000001;

    if (isSame) {
      unchangedRows.push(row);
      continue;
    }

    if (saved?.isLocked) {
      throw new Error(
        `سعر الصنف ${row.product_id} في مستوى ${row.tier} مقفل ولا يطابق السعر المطلوب؛ لم تُعتمد أي أسعار.`,
      );
    }
    if (saved && !Number.isFinite(saved.price)) {
      throw new Error(
        `تعذرت قراءة السعر الحالي للصنف ${row.product_id}؛ أوقفنا الاعتماد دون كتابة.`,
      );
    }

    changedRows.push({
      ...row,
      old_price: saved ? saved.price : 0,
    });
  }

  return { changedRows, unchangedRows };
}

export function resolveProductPriceInputs(
  inputs: readonly ProductPriceInput[],
  productIdsBySku: ReadonlyMap<string, string>,
): ProductPriceRow[] {
  return inputs.map((input) => {
    const productId = productIdsBySku.get(input.sku);
    if (!productId) {
      throw new Error(`لم يُعثر على الصنف ${input.sku} لحفظ ${input.tier}؛ أُوقف اعتماد الأسعار.`);
    }
    return { product_id: productId, tier: input.tier, price: input.price };
  });
}

/**
 * A bulk import can finish its job record while individual rows failed.
 * Price writes must be all-or-error at the UI boundary.
 */
export function assertImportJobFullyWritten(
  result: ImportJobResult,
  expectedRows: number,
  context: string,
): void {
  const expectedWrites = expectedRows - result.deduped;
  const complete =
    result.status === "completed" &&
    result.read === expectedRows &&
    result.failed === 0 &&
    result.written === expectedWrites;

  if (!complete) {
    const job = result.jobId ? ` (رقم المهمة: ${result.jobId})` : "";
    throw new Error(
      `${context}: لم يكتمل الحفظ؛ كُتب ${result.written} من ${expectedWrites} صف، وفشل ${result.failed} صف.${job}`,
    );
  }
}

export function assertProductPricesPersisted(
  expected: ProductPriceRow[],
  persisted: Array<{ product_id: string; tier: string; price: number | string }>,
): void {
  const expectedByKey = new Map<string, ProductPriceRow>();
  for (const row of expected) {
    expectedByKey.set(`${row.product_id}::${row.tier}`, row);
  }

  const persistedByKey = new Map(
    persisted.map((row) => [`${row.product_id}::${row.tier}`, Number(row.price)]),
  );
  const missing: string[] = [];
  const mismatched: string[] = [];

  for (const [key, row] of expectedByKey) {
    const actual = persistedByKey.get(key);
    if (actual === undefined) {
      missing.push(row.tier);
    } else if (!Number.isFinite(actual) || Math.abs(actual - Number(row.price)) > 0.000001) {
      mismatched.push(row.tier);
    }
  }

  if (missing.length || mismatched.length) {
    const reasons = [
      missing.length ? `المستويات غير الموجودة: ${missing.join("، ")}` : "",
      mismatched.length ? `المستويات ذات القيمة المختلفة: ${mismatched.join("، ")}` : "",
    ]
      .filter(Boolean)
      .join("؛ ");
    throw new Error(`لم يتم تأكيد حفظ جميع أسعار البيع في قاعدة البيانات. ${reasons}`);
  }
}

/** Verify the persisted values through the caller's authenticated RLS context. */
export async function verifyProductPricesPersisted(
  client: SupabaseClient<Database>,
  expected: ProductPriceRow[],
): Promise<void> {
  if (!expected.length) return;
  const productIds = [...new Set(expected.map((row) => row.product_id))];
  const tiers = [...new Set(expected.map((row) => row.tier))];
  const { data, error } = await client
    .from("product_prices")
    .select("product_id,tier,price")
    .in("product_id", productIds)
    .in("tier", tiers);

  if (error) {
    throw new Error(`تعذر التحقق من أسعار البيع بعد الحفظ: ${error.message ?? String(error)}`);
  }

  assertProductPricesPersisted(expected, data ?? []);
}

/** Deterministic UUID for an import price chunk; identical retries replay instead of duplicating audit rows. */
export async function createProductPriceImportBatchId(
  fileHash: string | null | undefined,
  fileVersion: number,
  batchIndex: number,
  rows: readonly ProductPriceRow[],
): Promise<string> {
  if (!Number.isSafeInteger(fileVersion) || fileVersion < 1) {
    throw new Error("رقم نسخة ملف الاستيراد غير صالح.");
  }
  if (!Number.isSafeInteger(batchIndex) || batchIndex < 0) {
    throw new Error("رقم دفعة الأسعار غير صالح.");
  }
  if (!globalThis.crypto?.subtle) {
    throw new Error("المتصفح لا يدعم توليد مفتاح آمن لمنع تكرار اعتماد الأسعار.");
  }

  const canonicalRows = rows
    .map((row) => ({
      product_id: String(row.product_id),
      tier: row.tier,
      price: Number((Number(row.price) + Number.EPSILON).toFixed(2)),
      ...(typeof row.old_price === "number"
        ? { old_price: Number((Number(row.old_price) + Number.EPSILON).toFixed(2)) }
        : {}),
    }))
    .sort((a, b) => a.product_id.localeCompare(b.product_id) || a.tier.localeCompare(b.tier));
  const identity = JSON.stringify({
    purpose: "product-price-import-v1",
    fileHash: fileHash ?? null,
    fileVersion,
    batchIndex,
    rows: canonicalRows,
  });
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(identity)),
  );
  const bytes = digest.slice(0, 16);
  // UUID v8: application-defined deterministic identifier derived from SHA-256.
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

export const MAX_PRICING_BATCH_ROWS = 2000;

export type ImportedPriceBatchResult = {
  applied: number;
  replayed: boolean;
};

/** Imported sale prices use the same atomic transaction as Pricing Engine. */
export async function applyImportedProductPriceBatch(
  client: SupabaseClient<Database>,
  batchId: string,
  rows: readonly ProductPriceRow[],
  reason: string,
): Promise<ImportedPriceBatchResult> {
  if (!rows.length || rows.length > MAX_PRICING_BATCH_ROWS) {
    throw new Error(`دفعة الأسعار يجب أن تحتوي من 1 إلى ${MAX_PRICING_BATCH_ROWS} صف.`);
  }
  const rpcRows = rows.map((row) => ({
    product_id: row.product_id,
    tier: row.tier,
    new_price: Number((Number(row.price) + Number.EPSILON).toFixed(2)),
    ...(typeof row.old_price === "number" ? { old_price: row.old_price } : {}),
  }));
  const { data, error } = await client.rpc(
    "apply_pricing_batch" as never,
    {
      _batch_id: batchId,
      _rows: rpcRows,
      _source: "import",
      _reason: reason,
    } as never,
  );
  if (error) throw error;

  const raw = Array.isArray(data) ? data[0] : data;
  const result = raw as { applied?: unknown; replayed?: unknown } | null;
  const applied = Number(result?.applied);
  if (!Number.isInteger(applied) || applied !== rows.length) {
    throw new Error("لم تؤكد قاعدة البيانات اعتماد جميع صفوف دفعة الأسعار.");
  }
  return { applied, replayed: result?.replayed === true };
}
