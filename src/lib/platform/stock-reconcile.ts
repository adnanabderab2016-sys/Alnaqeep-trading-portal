/**
 * المرحلة 2 — وحدة مطابقة المخزون (Stock Reconciliation Unit)
 * -----------------------------------------------------------
 * المسار الوحيد لمطابقة المخزون التحليلي (ai_stock_snapshot) مع المخزون
 * التشغيلي (products). المطابقة تتم بالمفتاح التجاري القياسي فقط:
 *   1) مطابقة قياسية دقيقة (canonical exact)
 *   2) مطابقة احتياطية متساهلة (بدون أصفار بادئة/فواصل) عند غياب الدقيقة
 *   3) ما يطابق أكثر من صنف يُعلَّم «غير فريد» ولا يُكتب إطلاقًا
 * لا يُحذف أو يُصفَّر أي صنف غائب عن اللقطة (ليست Full Dataset).
 * التنفيذ الفعلي للكتابة يبقى في دوال قاعدة البيانات الذرية القائمة.
 */
import { supabase } from "@/integrations/supabase/client";
import { looseCode, matchCode } from "./ssot";

export interface AnalyticalStockRow {
  sku: unknown;
  quantity: unknown;
  warehouse?: unknown;
}

export interface OperationalProductRow {
  id: string;
  sku: unknown;
  name?: unknown;
  stock: number;
  stock_known?: boolean | null;
}

export interface StockMatchChange {
  productId: string;
  sku: string;
  name: string;
  from: number;
  to: number;
  via: "exact" | "loose";
}

export interface StockMatchResult {
  analyticalSkus: number;
  matched: number;
  willUpdate: number;
  unchanged: number;
  unmatched: {
    sku: string;
    qty: number | null;
    reason?: "product_not_found" | "quantity_missing";
  }[];
  ambiguous: { sku: string; qty: number; products: number }[];
  changes: StockMatchChange[];
}

const toQty = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? Math.trunc(n) : null;
};

/**
 * المطابقة الحتمية (Deterministic) — دالة نقية قابلة للاختبار،
 * تُجمّع كميات نفس الصنف عبر كل المخازن قبل المقارنة.
 */
export function matchStock(
  analytical: readonly AnalyticalStockRow[],
  products: readonly OperationalProductRow[],
): StockMatchResult {
  const exact = new Map<string, OperationalProductRow[]>();
  const loose = new Map<string, OperationalProductRow[]>();
  for (const p of products) {
    const e = matchCode(p.sku);
    const l = looseCode(p.sku);
    if (e) (exact.get(e) ?? exact.set(e, []).get(e)!).push(p);
    if (l) (loose.get(l) ?? loose.set(l, []).get(l)!).push(p);
  }

  // Aggregate all warehouses. If any current warehouse snapshot omits
  // quantity, the SKU is not safe to reconcile: do not sum only known parts.
  const totals = new Map<string, { raw: string; qty: number }>();
  const incomplete = new Map<string, string>();
  for (const r of analytical) {
    const key = matchCode(r.sku);
    if (!key) continue;
    const raw = String(r.sku ?? "").trim();
    const q = toQty(r.quantity);
    if (q == null) {
      incomplete.set(key, raw);
      continue;
    }
    const cur = totals.get(key);
    if (cur) cur.qty += q;
    else totals.set(key, { raw, qty: q });
  }

  const keys = new Set([...totals.keys(), ...incomplete.keys()]);
  const out: StockMatchResult = {
    analyticalSkus: keys.size,
    matched: 0,
    willUpdate: 0,
    unchanged: 0,
    unmatched: [],
    ambiguous: [],
    changes: [],
  };

  for (const key of keys) {
    if (incomplete.has(key)) {
      out.unmatched.push({
        sku: incomplete.get(key) ?? key,
        qty: null,
        reason: "quantity_missing",
      });
      continue;
    }

    const entry = totals.get(key);
    if (!entry) continue;
    const { raw, qty } = entry;
    let hits = exact.get(key) ?? [];
    let via: "exact" | "loose" = "exact";
    if (!hits.length) {
      hits = loose.get(looseCode(raw)) ?? [];
      via = "loose";
    }
    if (!hits.length) {
      out.unmatched.push({ sku: raw, qty, reason: "product_not_found" });
      continue;
    }
    if (hits.length > 1) {
      out.ambiguous.push({ sku: raw, qty, products: hits.length });
      continue;
    }

    const product = hits[0];
    out.matched++;
    const from = Number(product.stock ?? 0);
    if (from === qty && product.stock_known === true) {
      out.unchanged++;
      continue;
    }
    out.willUpdate++;
    out.changes.push({
      productId: product.id,
      sku: String(product.sku ?? ""),
      name: String(product.name ?? ""),
      from,
      to: qty,
      via,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// المسار التشغيلي الوحيد (يستدعي دوال قاعدة البيانات الذرية القائمة)
// ---------------------------------------------------------------------------

export interface StockSyncPreview {
  ai_skus: number;
  matched: number;
  will_update: number;
  unchanged: number;
  unmatched: number;
  ambiguous: number;
  sample_unmatched: {
    sku: string;
    qty: number | null;
    reason?: "quantity_missing" | "product_not_found";
  }[];
  sample_ambiguous: { sku: string; qty: number; products: number }[];
  sample_changes: { sku: string; name: string; old: number; new: number }[];
}

function firstRpcRecord(data: unknown): Record<string, unknown> | null {
  const candidate = Array.isArray(data) ? data[0] : data;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return null;
  }
  return candidate as Record<string, unknown>;
}

export interface StockSyncApplyResult {
  snapshot_id: string;
  updated: number;
  unchanged: number;
  unmatched: number;
  ambiguous: number;
  matched: number;
  changes: StockMatchChange[];
}

export async function previewStockSync(): Promise<StockSyncPreview | null> {
  const { data, error } = await supabase.rpc("preview_ai_stock_sync");
  if (error) throw error;
  return firstRpcRecord(data) as unknown as StockSyncPreview | null;
}

export async function applyStockSync(): Promise<StockSyncApplyResult | null> {
  const { data, error } = await supabase.rpc("apply_ai_stock_sync");
  if (error) throw error;
  return firstRpcRecord(data) as unknown as StockSyncApplyResult | null;
}

export async function rollbackStockSync(snapshotId: string) {
  const { error } = await supabase.rpc("rollback_ai_stock_sync", { _snapshot_id: snapshotId });
  if (error) throw error;
  return true;
}
