/**
 * تطبيق أسعار محرك التسعير داخل معاملة PostgreSQL واحدة.
 * تحفظ الأسعار وسجل التغيير والتدقيق وoutbox معاً؛ أي فشل يلغي الدفعة كلها.
 */
import { supabase } from "@/integrations/supabase/client";
import type { Tier } from "@/hooks/use-auth";
import {
  previewPricing,
  previewPricingCascade,
  SCOPE_LABEL,
  type PreviewLine,
  type PricingRule,
  type PricingTarget,
} from "./engine";

export interface ApplyPricingResult {
  applied: number;
  batchId: string;
  lines: PreviewLine[];
  replayed?: boolean;
}

export interface ExplicitPriceChange {
  productId: string;
  tier: Tier;
  oldPrice: number;
  newPrice: number;
  ruleId?: string | null;
}

async function persistPricingBatch(
  updates: readonly ExplicitPriceChange[],
  opts: { source?: string; reason?: string },
  lines: PreviewLine[],
): Promise<ApplyPricingResult> {
  const batchId = crypto.randomUUID();
  if (!updates.length) return { applied: 0, batchId, lines: [] };

  const seen = new Set<string>();
  const rows = updates.map((update) => {
    if (
      !Number.isFinite(update.oldPrice) ||
      !Number.isFinite(update.newPrice) ||
      update.newPrice <= 0
    ) {
      throw new Error("رُفض تطبيق التسعير: يجب أن يكون كل سعر بيع موجبًا وصالحًا.");
    }

    const key = `${update.productId}::${update.tier}`;
    if (seen.has(key)) throw new Error("تحتوي دفعة التسعير على الصنف والمستوى أكثر من مرة.");
    seen.add(key);

    return {
      product_id: update.productId,
      tier: update.tier,
      old_price: Number(update.oldPrice.toFixed(2)),
      new_price: Number(update.newPrice.toFixed(2)),
      rule_id: update.ruleId ?? null,
    };
  });

  const { data, error } = await supabase.rpc(
    "apply_pricing_batch" as never,
    {
      _batch_id: batchId,
      _rows: rows,
      _source: opts.source ?? "engine",
      _reason: opts.reason ?? null,
    } as never,
  );

  if (error) throw error;

  const raw = Array.isArray(data) ? data[0] : data;
  const result = raw as { applied?: unknown; replayed?: unknown } | null;
  const applied = Number(result?.applied);
  if (!Number.isInteger(applied) || applied !== updates.length) {
    throw new Error("لم تؤكد قاعدة البيانات حفظ جميع أسعار الدفعة؛ لم يُعلن نجاح التطبيق.");
  }

  return {
    applied,
    batchId,
    lines,
    replayed: result?.replayed === true,
  };
}

/** اعتماد نتائج المعاينة في دفعة ذرّية واحدة. */
export async function applyPricingLines(
  lines: readonly PreviewLine[],
  opts: { source?: string; reason?: string } = {},
): Promise<ApplyPricingResult> {
  const toApply = lines.filter((line) => line.willApply);
  const updates = toApply.map((line) => ({
    productId: line.productId,
    tier: line.tier,
    oldPrice: line.currentPrice,
    newPrice: line.nextPrice,
    ruleId: line.ruleId,
  }));

  return persistPricingBatch(updates, opts, [...toApply]);
}

/** كتابة تغييرات سعر صريحة من الشبكة السريعة عبر نفس حارس الدفعات الذرّية. */
export async function applyExplicitPriceUpdates(
  updates: readonly ExplicitPriceChange[],
  opts: { source?: string; reason?: string } = {},
): Promise<ApplyPricingResult> {
  return persistPricingBatch(updates, opts, []);
}

/** احتساب القواعد ثم تطبيقها مباشرة على أصناف محددة. */
export async function applyPricingRules(
  rules: readonly PricingRule[],
  targets: readonly PricingTarget[],
  tiers: readonly Tier[],
  opts: { source?: string; reason?: string } = {},
): Promise<ApplyPricingResult> {
  return applyPricingLines(previewPricing(rules, targets, tiers), opts);
}

/**
 * Apply the exact same deterministic cascade shown by Pricing Engine preview.
 */
export async function applyPricingCascade(
  rules: readonly PricingRule[],
  targets: readonly PricingTarget[],
  opts: { source?: string; reason?: string } = {},
): Promise<ApplyPricingResult> {
  const lines = previewPricingCascade(rules, targets);
  return applyPricingLines(lines, { source: opts.source ?? "cascade", ...opts });
}
