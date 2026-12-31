import type { SupabaseClient } from "@supabase/supabase-js";
import type { Tier } from "@/hooks/use-auth";
import {
  canonicalBasePrice,
  previewPricingCascade,
  type PricingRule,
  type PricingTarget,
} from "@/lib/pricing/engine";
import type { Database } from "@/integrations/supabase/types";
import type { ImportJobResult } from "@/lib/import-upsert";
import { coerceValue, normalizeKey } from "./fields";

export type ProductPriceRow = {
  product_id: string;
  tier: Tier;
  price: number;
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
    const price = Number(value);
    return Number.isFinite(price) && price > 0;
  });
}

export type ExistingProductIdentity = { id: string; sku: string | null };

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
export function buildProductPriceInputs(
  rows: readonly Record<string, unknown>[],
): ProductPriceInput[] {
  const inputs: ProductPriceInput[] = [];
  const seenPrices = new Map<string, { price: number; row: number }>();

  for (const [rowIndex, row] of rows.entries()) {
    for (const source of PRICE_SOURCE_FIELDS) {
      const raw = row[source.field];
      if (raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "")) {
        continue;
      }

      const sourceRow = rowIndex + 2;
      const sku = String(row.sku ?? "").trim();
      if (!sku) {
        throw new Error(
          `لا يمكن اعتماد ${source.label} في صف الملف ${sourceRow} بدون رقم صنف مطابق.`,
        );
      }

      const coerced = coerceValue(source.field, raw);
      const parsedPrice = typeof coerced === "number" ? coerced : Number(coerced);
      const roundedPrice = Number.isFinite(parsedPrice)
        ? Math.round((parsedPrice + Number.EPSILON) * 100) / 100
        : Number.NaN;
      const hasExcessPrecision =
        Number.isFinite(parsedPrice) && Math.abs(parsedPrice - roundedPrice) > 0.0000001;
      const price = hasExcessPrecision ? Number.NaN : roundedPrice;
      if (!Number.isFinite(price) || price <= 0) {
        throw new Error(
          `قيمة ${source.label} للصنف ${sku} في صف الملف ${sourceRow} غير صالحة؛ يجب أن تكون أكبر من صفر وبحد أقصى منزلتين عشريتين.`,
        );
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

  return inputs;
}

/** Resolve each explicit SKU/tier price to the saved product id; never drop silently. */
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
      `${context}: لم يكتمل حفظ الأسعار؛ كُتب ${result.written} من ${expectedWrites} صف، وفشل ${result.failed} صف.${job}`,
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

export type ImportedPricingProduct = {
  id: string;
  name: string;
  sku: string | null;
  unit: string | null;
  category_id: string | null;
};

export type ImportedPricingStoredPrice = {
  product_id: string;
  tier: Tier;
  price: number | string;
  is_locked: boolean | null;
};

const PRICE_TIERS: readonly Tier[] = ["wholesale_wholesale", "wholesale", "retail"];
const priceRowKey = (productId: string, tier: Tier) => productId + "::" + tier;

/**
 * Pure import planner using the exact same base → wholesale → retail cascade
 * that powers the Smart Pricing screen.
 */
export function buildImportedPricingCascadeRows(
  importedRows: readonly ProductPriceRow[],
  products: readonly ImportedPricingProduct[],
  storedPrices: readonly ImportedPricingStoredPrice[],
  rules: readonly PricingRule[],
): ProductPriceRow[] {
  if (!importedRows.length) return [];

  const productsById = new Map(products.map((product) => [product.id, product]));
  const storedByKey = new Map<string, ImportedPricingStoredPrice>();
  for (const stored of storedPrices) {
    if (!PRICE_TIERS.includes(stored.tier)) {
      throw new Error("مستوى سعر محفوظ غير معروف للصنف " + stored.product_id + "؛ أوقفنا الاستيراد.");
    }
    const key = priceRowKey(stored.product_id, stored.tier);
    if (storedByKey.has(key)) {
      throw new Error("يوجد أكثر من سعر محفوظ للمستوى نفسه للصنف " + stored.product_id + ".");
    }
    storedByKey.set(key, stored);
  }

  const incomingByKey = new Map<string, ProductPriceRow>();
  const targetsById = new Map<string, PricingTarget>();

  for (const row of importedRows) {
    if (!PRICE_TIERS.includes(row.tier)) {
      throw new Error("مستوى السعر المستورد غير معروف: " + String(row.tier) + ".");
    }
    if (!Number.isFinite(row.price) || row.price <= 0) {
      throw new Error("كل سعر مستورد يجب أن يكون رقمًا موجبًا.");
    }
    const product = productsById.get(row.product_id);
    if (!product) {
      throw new Error("الصنف المرتبط بالسعر " + row.product_id + " غير موجود أو غير نشط.");
    }

    const key = priceRowKey(row.product_id, row.tier);
    const previous = incomingByKey.get(key);
    if (previous && Math.abs(previous.price - row.price) > 0.000001) {
      throw new Error("تعارضت قيمتان مستوردتان للمستوى نفسه للصنف " + (product.sku ?? product.id) + ".");
    }
    if (previous) continue;
    incomingByKey.set(key, row);

    if (!targetsById.has(product.id)) {
      const current: Record<Tier, number> = {
        wholesale_wholesale: 0,
        wholesale: 0,
        retail: 0,
      };
      const locked: Partial<Record<Tier, boolean>> = {};
      for (const tier of PRICE_TIERS) {
        const stored = storedByKey.get(priceRowKey(product.id, tier));
        if (stored) {
          const value = Number(stored.price);
          if (!Number.isFinite(value) || value < 0) {
            throw new Error("السعر المحفوظ للصنف " + (product.sku ?? product.id) + " غير صالح.");
          }
          current[tier] = value;
          if (stored.is_locked) locked[tier] = true;
        }
      }
      targetsById.set(product.id, {
        productId: product.id,
        name: product.name,
        sku: product.sku,
        categoryId: product.category_id,
        unit: product.unit,
        base: canonicalBasePrice(current),
        cost: null,
        current,
        locked,
      });
    }

    const target = targetsById.get(product.id)!;
    const existing = storedByKey.get(key);
    if (existing?.is_locked && Math.abs(Number(existing.price) - row.price) > 0.000001) {
      throw new Error(
        "السعر " + row.tier + " للصنف " + (product.sku ?? product.id) +
        " مقفول يدويًا؛ ألغِ القفل من تبويب التسعير قبل استيراد قيمة مختلفة.",
      );
    }
    target.current[row.tier] = row.price;
    target.base = canonicalBasePrice(target.current);
  }

  const planned = new Map<string, ProductPriceRow>();
  for (const row of incomingByKey.values()) {
    const stored = storedByKey.get(priceRowKey(row.product_id, row.tier));
    // A locked value already matching the workbook is a verified no-op.
    if (stored?.is_locked) continue;
    if (!stored || Math.abs(Number(stored.price) - row.price) > 0.000001) {
      planned.set(priceRowKey(row.product_id, row.tier), row);
    }
  }

  const cascadeLines = previewPricingCascade(rules, [...targetsById.values()]);
  for (const line of cascadeLines) {
    if (!line.willApply) continue;
    if (!Number.isFinite(line.nextPrice) || line.nextPrice <= 0) {
      throw new Error("أنتجت قاعدة التسعير قيمة غير صالحة للصنف " + (line.sku ?? line.productId) + ".");
    }
    const row: ProductPriceRow = {
      product_id: line.productId,
      tier: line.tier,
      price: Number(line.nextPrice.toFixed(2)),
    };
    planned.set(priceRowKey(row.product_id, row.tier), row);
  }

  const tierOrder = new Map(PRICE_TIERS.map((tier, index) => [tier, index]));
  return [...planned.values()].sort(
    (a, b) =>
      a.product_id.localeCompare(b.product_id) ||
      (tierOrder.get(a.tier) ?? 99) - (tierOrder.get(b.tier) ?? 99),
  );
}

/** Load the same active rules and lock state used by the Smart Pricing page. */
export async function buildImportedProductPricePlan(
  client: SupabaseClient<Database>,
  importedRows: readonly ProductPriceRow[],
): Promise<ProductPriceRow[]> {
  if (!importedRows.length) return [];

  const productIds = [...new Set(importedRows.map((row) => row.product_id))];
  const [productsResult, pricesResult, rulesResult] = await Promise.all([
    client
      .from("products")
      .select("id,name,sku,unit,category_id")
      .in("id", productIds)
      .is("deleted_at", null),
    client
      .from("product_prices")
      .select("product_id,tier,price,is_locked")
      .in("product_id", productIds),
    client
      .from("pricing_rules" as any)
      .select("*")
      .eq("is_active", true)
      .order("created_at", { ascending: false }),
  ]);

  if (productsResult.error) {
    throw new Error("تعذر قراءة الأصناف لتجهيز سياسة التسعير الذكي؛ لم تُكتب أي أسعار.");
  }
  if (pricesResult.error) {
    throw new Error("تعذر قراءة الأسعار والأقفال اليدوية؛ أوقفنا الاعتماد لحماية التسعيرات.");
  }
  if (rulesResult.error) {
    throw new Error("تعذر قراءة قواعد التسعير الذكي؛ أوقفنا الاعتماد دون تغيير الأسعار.");
  }

  const products = (productsResult.data ?? []) as ImportedPricingProduct[];
  if (products.length !== productIds.length) {
    throw new Error("تعذر مطابقة كل الأصناف المستوردة مع الكتالوج النشط؛ لم تُكتب أي أسعار.");
  }
  const rules = ((rulesResult.data ?? []) as any[]).map((rule) => ({
    ...rule,
    value: Number(rule.value),
    rounding: Number(rule.rounding),
    is_active: rule.is_active === true,
  })) as PricingRule[];

  return buildImportedPricingCascadeRows(
    importedRows,
    products,
    (pricesResult.data ?? []) as ImportedPricingStoredPrice[],
    rules,
  );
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
