import type { SupabaseClient } from "@supabase/supabase-js";
import type { Tier } from "@/hooks/use-auth";
import type { Database } from "@/integrations/supabase/types";
import type { ImportJobResult } from "@/lib/import-upsert";

export type ProductPriceRow = {
  product_id: string;
  tier: Tier;
  price: number;
};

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
    ].filter(Boolean).join("؛ ");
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
