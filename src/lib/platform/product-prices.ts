import type { SupabaseClient } from "@supabase/supabase-js";
import type { Tier } from "@/hooks/use-auth";
import type { Database } from "@/integrations/supabase/types";
import type { ImportJobResult } from "@/lib/import-upsert";
import { coerceValue } from "./fields";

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

  for (const row of rows) {
    for (const source of PRICE_SOURCE_FIELDS) {
      const raw = row[source.field];
      if (raw === null || raw === undefined || raw === "") continue;

      const sku = String(row.sku ?? "").trim();
      if (!sku) {
        throw new Error(`لا يمكن اعتماد ${source.label} بدون رقم صنف مطابق.`);
      }

      const coerced = coerceValue(source.field, raw);
      const price = typeof coerced === "number" ? coerced : Number(coerced);
      if (!Number.isFinite(price) || price <= 0) {
        throw new Error(`قيمة ${source.label} للصنف ${sku} غير صالحة؛ يجب أن تكون أكبر من صفر.`);
      }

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
