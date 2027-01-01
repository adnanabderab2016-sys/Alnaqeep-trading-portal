/**
 * لوحة التعديل السريع — تعرض الرصيد المعتمد وتسمح بتغيير السعر الأساسي.
 * تعديل المخزون المباشر معطل هنا حتى يمر عبر إجراء جرد موثّق ودفتر حركة.
 */
import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Zap } from "lucide-react";
import { QuickDataGrid, type GridColumn } from "./QuickDataGrid";
import { productsRepo } from "@/lib/data/catalog.repo";
import { supabase } from "@/integrations/supabase/client";
import { guardSensitive } from "@/lib/offline/guards";
import { usePermissions } from "@/hooks/use-permissions";
import { applyExplicitPriceUpdates } from "@/lib/pricing/apply";
import type { Tier } from "@/hooks/use-auth";

/** الفئة المرجعية للسعر الأساسي. */
const BASE_TIER: Tier = "wholesale_wholesale";

interface Row {
  id: string;
  name: string;
  sku: string | null;
  stock: number;
  stockKnown: boolean;
  base: number;
}

export function QuickEditPanel() {
  const qc = useQueryClient();
  const { can } = usePermissions();
  const canStock = can("stock.edit");
  const canPrice = can("pricing.apply");

  const { data: rows = [] } = useQuery({
    queryKey: ["quick-edit-rows"],
    queryFn: async (): Promise<Row[]> => {
      const products = await productsRepo.list({
        activeOnly: true,
        select: "id,name,sku,stock,stock_known",
      });
      const { data: prices, error } = await supabase
        .from("product_prices")
        .select("product_id,price,tier")
        .eq("tier", BASE_TIER);
      if (error) throw error;

      const priceByProduct = new Map(
        (prices ?? []).map((price) => [price.product_id, Number(price.price) || 0]),
      );

      return products.map((product) => ({
        id: product.id,
        name: product.name,
        sku: product.sku ?? null,
        stock: Number(product.stock) || 0,
        stockKnown: product.stock_known === true,
        base: priceByProduct.get(product.id) ?? 0,
      }));
    },
  });

  const columns = useMemo<GridColumn<Row>[]>(
    () => [
      {
        key: "name",
        label: "الصنف",
        value: (row) => (row.sku ? `${row.name} — ${row.sku}` : row.name),
      },
      {
        key: "stock",
        label: "الرصيد المعتمد",
        value: (row) => (row.stockKnown ? row.stock : "غير معروف"),
        editable: false,
        width: "24%",
        align: "center",
      },
      {
        key: "base",
        label: "السعر الأساسي",
        value: (row) => row.base,
        editable: canPrice,
        width: "28%",
        align: "center",
      },
    ],
    [canPrice],
  );

  const onSave = async (changes: Record<string, Record<string, number>>) => {
    const ids = Object.keys(changes);
    if (!ids.length) return;

    // Defense in depth: this grid must never write product stock directly.
    if (ids.some((id) => changes[id].stock !== undefined)) {
      toast.error("تعديل المخزون المباشر متوقف؛ اعتمد الرصيد من إجراء الجرد الموثّق.");
      return;
    }

    const hasPrice = ids.some((id) => changes[id].base !== undefined);
    if (!hasPrice) return;
    if (!guardSensitive("pricing.apply")) return;

    const rowById = new Map(rows.map((row) => [row.id, row]));
    const priceUpdates = ids.flatMap((id) => {
      const value = changes[id].base;
      if (value === undefined) return [];
      const row = rowById.get(id);
      if (!row)
        throw new Error("تعذر العثور على بيانات الصنف الحالية؛ حدّث القائمة ثم أعد المحاولة.");
      return [
        {
          productId: id,
          tier: BASE_TIER,
          oldPrice: row.base,
          newPrice: value,
          ruleId: null,
        },
      ];
    });

    try {
      const result = await applyExplicitPriceUpdates(priceUpdates, {
        source: "quick_edit",
        reason: "تعديل السعر الأساسي من الشبكة السريعة",
      });
      toast.success(`تم حفظ ${result.applied} سعر أساسي عبر دفعة موثّقة.`);
      await qc.invalidateQueries({ queryKey: ["quick-edit-rows"] });
      await qc.invalidateQueries({ queryKey: ["pricing-targets"] });
      await qc.invalidateQueries({ queryKey: ["admin-stats"] });
      await qc.invalidateQueries({ queryKey: ["admin-exec-ops"] });
    } catch (error) {
      toast.error((error as Error).message || "تعذّر الحفظ");
    }
  };

  if (!canStock && !canPrice) return null;

  return (
    <section className="space-y-2">
      <h2 className="font-bold flex items-center gap-2 text-sm">
        <Zap className="w-4 h-4 text-gold" /> الأسعار والرصيد المعتمد
      </h2>
      <p className="text-xs text-muted-foreground">
        الرصيد غير المعتمد يظهر «غير معروف». إدخال أو تعديل المخزون يتم عبر إجراء جرد موثّق فقط.
      </p>
      <QuickDataGrid
        rows={rows}
        columns={columns}
        rowId={(row) => row.id}
        searchText={(row) => `${row.name} ${row.sku ?? ""}`}
        onSave={onSave}
        emptyLabel="لا توجد أصناف فعّالة"
      />
    </section>
  );
}
