/**
 * جزء من صفحة إدارة الأصناف — قُسِّمت في المرحلة السادسة (بند 6).
 * السلوك والمسار والمعاملات كما هي تمامًا؛ التقسيم عرضي/تنظيمي فقط.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { productsRepo, categoriesRepo, describeError } from "@/lib/data";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Plus,
  Trash2,
  X,
  Upload,
  Image as ImageIcon,
  AlertTriangle,
  Download,
  Save,
  Search,
  RefreshCw,
  Filter,
  CheckSquare,
  Square,
  Package,
  DollarSign,
  Tags,
  Megaphone,
  Pencil,
} from "lucide-react";
import { readSheetMatrix, writeSheetFile } from "@/lib/platform/sheets";
import { ALL_TIERS, TIER_LABEL } from "@/lib/tiers";
import type { Tier } from "@/hooks/use-auth";
import { logAudit } from "@/lib/audit";
import Countdown from "@/components/Countdown";
import { optimizeImage } from "@/lib/image-optimize";
import { runImportJob } from "@/lib/import-upsert";
import {
  assertImportJobFullyWritten,
  resolveEffectiveTierPrices,
  verifyProductPricesPersisted,
} from "@/lib/platform/product-prices";
/* ============================ PRICING & STOCK TAB ============================ */

type PriceRow = {
  id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  category: string;
  stock: number;
  prices: Record<Tier, number>;
  explicitPrices: Record<Tier, boolean>;
};
const LOW_THRESHOLD = 50;
function stockStatus(stock: number): { label: string; cls: string } {
  if (stock <= 0) return { label: "غير متوفر", cls: "bg-destructive/15 text-destructive" };
  if (stock < LOW_THRESHOLD) return { label: "مشارف على النفاذ", cls: "bg-gold/20 text-gold" };
  return { label: "متوفر", cls: "bg-primary/10 text-primary" };
}

export function PricingTab() {
  const qc = useQueryClient();
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ["pricing-grid"],
    queryFn: async () => {
      const { data } = await supabase
        .from("products")
        .select("id,name,sku,barcode,stock,categories(name),product_prices(tier,price)")
        .is("deleted_at", null)
        .order("sku", { ascending: true, nullsFirst: false });
      return (data ?? []) as any[];
    },
  });

  const [rows, setRows] = useState<PriceRow[]>([]);
  const [dirty, setDirty] = useState<Set<string>>(new Set());
  const [dirtyPrices, setDirtyPrices] = useState<Set<string>>(new Set());
  const [dirtyStocks, setDirtyStocks] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!data) return;
    setRows(
      data.map((p: any) => {
        const effective = resolveEffectiveTierPrices(p.product_prices ?? []);
        return {
          id: p.id,
          name: p.name,
          sku: p.sku,
          barcode: p.barcode,
          category: p.categories?.name ?? "-",
          stock: Number(p.stock) || 0,
          prices: effective.prices,
          explicitPrices: effective.explicitPrices,
        };
      }),
    );
    setDirty(new Set());
    setDirtyPrices(new Set());
    setDirtyStocks(new Set());
  }, [data]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(s) ||
        (r.sku ?? "").toLowerCase().includes(s) ||
        (r.barcode ?? "").includes(s) ||
        r.category.toLowerCase().includes(s),
    );
  }, [rows, q]);

  const setPrice = (id: string, tier: Tier, val: number) => {
    setRows((previous) =>
      previous.map((row) => {
        if (row.id !== id) return row;
        const prices = { ...row.prices, [tier]: val };
        if (tier === "wholesale_wholesale") {
          if (!row.explicitPrices.wholesale) prices.wholesale = val;
          if (!row.explicitPrices.retail) prices.retail = val;
        }
        return {
          ...row,
          prices,
          explicitPrices: { ...row.explicitPrices, [tier]: true },
        };
      }),
    );
    setDirty((previous) => new Set(previous).add(id));
    setDirtyPrices((previous) => new Set(previous).add(id + "::" + tier));
  };
  const setStock = (id: string, val: number) => {
    setRows((prev) =>
      prev.map((row) =>
        row.id === id ? { ...row, stock: Math.max(0, Number.isFinite(val) ? val : 0) } : row,
      ),
    );
    setDirty((prev) => new Set(prev).add(id));
    setDirtyStocks((prev) => new Set(prev).add(id));
  };

  const saveAll = async () => {
    if (!dirty.size) return toast.info("لا توجد تغييرات");
    const changed = rows.filter((row) => dirty.has(row.id));
    const pricePayload = changed.flatMap((row) =>
      ALL_TIERS.filter((tier) => dirtyPrices.has(row.id + "::" + tier)).map((tier) => ({
        product_id: row.id,
        tier,
        price: Number(row.prices[tier]) || 0,
      })),
    );
    const invalidPrice = pricePayload.find((row) => !Number.isFinite(row.price) || row.price <= 0);
    if (invalidPrice)
      return toast.error("كل سعر مستقل تعدّله يجب أن يكون رقمًا أكبر من صفر؛ لم تُحفظ أي تغييرات.");

    const stockRows = changed.filter((row) => dirtyStocks.has(row.id));
    setBusy(true);
    try {
      // لا نكتب قيم الفئات الموروثة كسعر مستقل، ولا نلمس الأسعار عند تعديل المخزون فقط.
      if (pricePayload.length) {
        const result = await runImportJob({
          client: supabase,
          table: "product_prices",
          rows: pricePayload,
          source: "ui",
          notes: "pricing:explicit_tier_save",
          strict: true,
        });
        assertImportJobFullyWritten(result, pricePayload.length, "حفظ التسعيرات");
        await verifyProductPricesPersisted(supabase, pricePayload);
      }
      for (const row of stockRows) {
        await productsRepo.setStock(row.id, row.stock);
      }
    } catch (err: any) {
      setBusy(false);
      return toast.error(err?.message ?? describeError(err));
    }

    setBusy(false);
    await logAudit("pricing_bulk_update", "product_prices", undefined, {
      products: changed.length,
      explicit_price_rows: pricePayload.length,
      stock_rows: stockRows.length,
    });
    setDirty(new Set());
    setDirtyPrices(new Set());
    setDirtyStocks(new Set());
    toast.success(
      "تم حفظ " +
        pricePayload.length +
        " سعر مستقل و" +
        stockRows.length +
        " تحديث مخزون. المستويات غير المعدّلة تظل مرتبطة بالسعر الأساسي.",
    );
    await qc.invalidateQueries();
  };

  const exportExcel = async () => {
    const aoa: any[][] = [
      [
        "ID",
        "الاسم",
        "رقم الصنف",
        "الباركود",
        "التصنيف",
        "المخزون",
        TIER_LABEL.wholesale_wholesale,
        TIER_LABEL.wholesale,
        TIER_LABEL.retail,
      ],
    ];
    for (const r of rows)
      aoa.push([
        r.id,
        r.name,
        r.sku ?? "",
        r.barcode ?? "",
        r.category,
        r.stock,
        r.prices.wholesale_wholesale,
        r.explicitPrices.wholesale ? r.prices.wholesale : "",
        r.explicitPrices.retail ? r.prices.retail : "",
      ]);
    await writeSheetFile(
      [{ name: "التسعيرة", aoa }],
      `pricing-${new Date().toISOString().slice(0, 10)}.xlsx`,
    );
  };

  const importExcel = async (file: File) => {
    setBusy(true);
    try {
      const matrix: any[][] = await readSheetMatrix(file);
      const header: string[] = (matrix[0] ?? []).map((value: any) => String(value).trim());
      const dataRows = matrix.slice(1);
      const byId = new Map(rows.map((row) => [row.id, row]));
      const bySku = new Map(
        rows.filter((row) => row.sku).map((row) => [row.sku!.toLowerCase(), row]),
      );
      const byName = new Map(rows.map((row) => [row.name.trim().toLowerCase(), row]));
      const idx = {
        id: header.findIndex((value) => /^id|معرّف|معرف/i.test(value)),
        name: header.findIndex((value) => /name|الاسم|اسم/i.test(value)),
        sku: header.findIndex((value) => /sku|رقم الصنف|كود الصنف/i.test(value)),
        stock: header.findIndex((value) => /stock|المخزون|الكمية/i.test(value)),
        ww: header.findIndex(
          (value) =>
            value === TIER_LABEL.wholesale_wholesale ||
            /wholesale_wholesale|السعر الأساسي|^السعر$|^price$/i.test(value),
        ),
        w: header.findIndex(
          (value) => value === TIER_LABEL.wholesale || /^wholesale$/i.test(value),
        ),
        r: header.findIndex((value) => value === TIER_LABEL.retail || /retail/i.test(value)),
      };
      if (idx.ww < 0) {
        toast.error("عمود السعر الأساسي غير موجود؛ أوقفنا الاستيراد دون كتابة.");
        setBusy(false);
        return;
      }

      let matched = 0;
      const updates: { product_id: string; tier: Tier; price: number }[] = [];
      const stockUpdates: { id: string; stock: number }[] = [];
      const newRows = [...rows];

      for (let rowIndex = 0; rowIndex < dataRows.length; rowIndex += 1) {
        const row = dataRows[rowIndex];
        if (!row || !row.length) continue;
        const id = idx.id >= 0 ? String(row[idx.id] ?? "").trim() : "";
        const name = idx.name >= 0 ? String(row[idx.name] ?? "").trim() : "";
        const sku = idx.sku >= 0 ? String(row[idx.sku] ?? "").trim() : "";
        const target =
          (id && byId.get(id)) ||
          (sku && bySku.get(sku.toLowerCase())) ||
          (name && byName.get(name.toLowerCase()));
        if (!target) continue;

        const importedPrices: Partial<Record<Tier, number>> = {};
        for (const [tier, columnIndex, label] of [
          ["wholesale_wholesale", idx.ww, "السعر الأساسي"],
          ["wholesale", idx.w, "سعر الجملة"],
          ["retail", idx.r, "سعر التجزئة"],
        ] as const) {
          if (columnIndex < 0) continue;
          const raw = row[columnIndex];
          if (raw === undefined || raw === null || raw === "") continue;
          const price = Number(raw);
          if (!Number.isFinite(price) || price <= 0) {
            throw new Error(
              "قيمة " +
                label +
                " غير صالحة في الصف " +
                (rowIndex + 2) +
                "؛ يجب أن تكون أكبر من صفر.",
            );
          }
          importedPrices[tier] = price;
        }

        const hasAnyImportedPrice = Object.keys(importedPrices).length > 0;
        if (
          hasAnyImportedPrice &&
          importedPrices.wholesale_wholesale === undefined &&
          target.prices.wholesale_wholesale <= 0
        ) {
          throw new Error(
            "يجب تحديد السعر الأساسي قبل اعتماد أسعار الجملة أو التجزئة (الصف " +
              (rowIndex + 2) +
              ").",
          );
        }

        let importedStock: number | undefined;
        if (idx.stock >= 0) {
          const rawStock = row[idx.stock];
          if (rawStock !== undefined && rawStock !== null && rawStock !== "") {
            const stock = Number(rawStock);
            if (!Number.isFinite(stock) || stock < 0) {
              throw new Error(
                "قيمة المخزون غير صالحة في الصف " + (rowIndex + 2) + "؛ لم تُحوَّل إلى صفر.",
              );
            }
            importedStock = stock;
          }
        }

        if (!hasAnyImportedPrice && importedStock === undefined) continue;
        for (const tier of ALL_TIERS) {
          const price = importedPrices[tier];
          if (price !== undefined) updates.push({ product_id: target.id, tier, price });
        }
        if (importedStock !== undefined) stockUpdates.push({ id: target.id, stock: importedStock });

        const rowIndexInState = newRows.findIndex((candidate) => candidate.id === target.id);
        if (rowIndexInState >= 0) {
          const explicitPrices = { ...target.explicitPrices };
          for (const tier of ALL_TIERS) {
            if (importedPrices[tier] !== undefined) explicitPrices[tier] = true;
          }
          const prices = { ...target.prices, ...importedPrices };
          if (!explicitPrices.wholesale) prices.wholesale = prices.wholesale_wholesale;
          if (!explicitPrices.retail) prices.retail = prices.wholesale_wholesale;
          newRows[rowIndexInState] = {
            ...target,
            stock: importedStock ?? target.stock,
            prices,
            explicitPrices,
          };
        }
        matched += 1;
      }

      if (!matched) {
        toast.error("لم تتم مطابقة أي منتج يحتوي على سعر أو مخزون صالح.");
        setBusy(false);
        return;
      }

      if (updates.length) {
        const result = await runImportJob({
          client: supabase,
          table: "product_prices",
          rows: updates,
          source: "ui",
          notes: "pricing:excel_import_explicit_tiers",
          strict: true,
        });
        assertImportJobFullyWritten(result, updates.length, "استيراد التسعيرات");
        await verifyProductPricesPersisted(supabase, updates);
      }
      for (const stock of stockUpdates) await productsRepo.setStock(stock.id, stock.stock);

      await logAudit("pricing_import", "product_prices", undefined, {
        products: matched,
        explicit_price_rows: updates.length,
        stock_rows: stockUpdates.length,
      });
      setRows(newRows);
      setDirty(new Set());
      setDirtyPrices(new Set());
      setDirtyStocks(new Set());
      toast.success(
        "تم استيراد " + matched + " منتج — الأسعار غير المحددة تظل افتراضية من السعر الأساسي.",
      );
      await qc.invalidateQueries();
    } catch (error: any) {
      toast.error(error?.message ?? String(error));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2 items-center justify-between">
        <p className="text-xs text-muted-foreground">
          السعر الأساسي هو الافتراضي للجملة والتجزئة؛ عدّل مستوى مستقلًا عند الحاجة فقط. حفظ المخزون
          لا يكتب أسعارًا. عند وصول الكمية أقل من {LOW_THRESHOLD} يظهر تنبيه "مشارف على النفاذ".
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => refetch()}
            className="h-9 px-3 rounded-lg border font-semibold text-sm flex items-center gap-1 hover:bg-muted"
          >
            <RefreshCw className={`w-4 h-4 ${isFetching ? "animate-spin" : ""}`} /> تحديث
          </button>
          <button
            onClick={() => void exportExcel()}
            className="h-9 px-3 rounded-lg border font-semibold text-sm flex items-center gap-1 hover:bg-muted"
          >
            <Download className="w-4 h-4" /> تصدير
          </button>
          <label className="h-9 px-3 rounded-lg border font-semibold text-sm flex items-center gap-1 hover:bg-muted cursor-pointer">
            <Upload className="w-4 h-4" /> استيراد
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importExcel(f);
              }}
            />
          </label>
          <button
            disabled={busy || !dirty.size}
            onClick={saveAll}
            className="h-9 px-3 rounded-lg bg-primary text-primary-foreground font-bold text-sm flex items-center gap-1 disabled:opacity-50"
          >
            <Save className="w-4 h-4" /> حفظ {dirty.size ? `(${dirty.size})` : ""}
          </button>
        </div>
      </div>

      <div className="relative">
        <Search className="w-4 h-4 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="بحث بالاسم / SKU / الباركود / التصنيف..."
          className="w-full h-10 rounded-lg border bg-background pr-9 pl-3"
        />
      </div>

      <div className="bg-card border rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-muted sticky top-0">
              <tr>
                <th className="p-2 text-right whitespace-nowrap">الاسم</th>
                <th className="p-2 text-right whitespace-nowrap hidden md:table-cell">التصنيف</th>
                <th className="p-2 whitespace-nowrap">المخزون</th>
                <th className="p-2 whitespace-nowrap">الحالة</th>
                <th className="p-2 whitespace-nowrap">{TIER_LABEL.wholesale_wholesale}</th>
                <th className="p-2 whitespace-nowrap">{TIER_LABEL.wholesale}</th>
                <th className="p-2 whitespace-nowrap">{TIER_LABEL.retail}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {filtered.map((r) => {
                const st = stockStatus(r.stock);
                return (
                  <tr key={r.id} className={dirty.has(r.id) ? "bg-gold/10" : ""}>
                    <td className="p-2 font-semibold">{r.name}</td>
                    <td className="p-2 hidden md:table-cell text-muted-foreground">{r.category}</td>
                    <td className="p-1.5">
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={r.stock}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => setStock(r.id, Number(e.target.value))}
                        className="w-20 h-9 rounded border bg-background px-2 text-center"
                      />
                    </td>
                    <td className="p-2 text-center">
                      <span className={`text-[11px] font-bold px-2 py-1 rounded-full ${st.cls}`}>
                        {st.label}
                      </span>
                    </td>
                    {ALL_TIERS.map((t) => (
                      <td key={t} className="p-1.5">
                        <div className="space-y-1">
                          <input
                            type="number"
                            min={0.01}
                            step="0.01"
                            value={r.prices[t]}
                            onFocus={(e) => e.target.select()}
                            onChange={(e) => setPrice(r.id, t, Number(e.target.value))}
                            className="w-24 h-9 rounded border bg-background px-2 text-center"
                          />
                          {t !== "wholesale_wholesale" &&
                            !r.explicitPrices[t] &&
                            r.prices[t] > 0 && (
                              <span className="block text-[10px] text-muted-foreground text-center">
                                من الأساسي
                              </span>
                            )}
                        </div>
                      </td>
                    ))}
                  </tr>
                );
              })}
              {!filtered.length && !isLoading && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-muted-foreground">
                    لا توجد منتجات
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
