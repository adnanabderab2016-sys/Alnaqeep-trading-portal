import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  buildProductCategoryPlan,
  DEFAULT_PRODUCT_CATEGORY_SETTINGS,
  validateProductCategoryPlan,
  type ExistingProductCategory,
  type ProductCategoryInferenceSettings,
  type ProductCategoryPlan,
} from "@/lib/platform/product-category-inference";

export function ProductCategoryPreview({
  rows,
  onPlanChange,
}: {
  rows: readonly Record<string, unknown>[];
  onPlanChange: (plan: ProductCategoryPlan | null) => void;
}) {
  const [settings, setSettings] = useState<ProductCategoryInferenceSettings>({
    ...DEFAULT_PRODUCT_CATEGORY_SETTINGS,
  });
  const [nameOverrides, setNameOverrides] = useState<Record<string, string>>({});

  const categoriesQuery = useQuery({
    queryKey: ["product-category-inference", "categories"],
    queryFn: async (): Promise<ExistingProductCategory[]> => {
      const { data, error } = await supabase
        .from("categories")
        .select("id,name,parent_id,sort_order,sku_prefix,sku_category_key")
        .order("sort_order");
      if (error) throw error;
      return (data ?? []).map((category) => ({
        id: category.id,
        name: category.name,
        parent_id: category.parent_id,
        sort_order: category.sort_order,
        sku_prefix: category.sku_prefix,
        sku_category_key: category.sku_category_key,
      }));
    },
    staleTime: 0,
    refetchOnMount: "always",
    retry: 1,
  });

  const basePlan = useMemo(() => {
    if (categoriesQuery.isLoading || categoriesQuery.isError || !categoriesQuery.data) return null;
    return buildProductCategoryPlan(rows, settings, categoriesQuery.data);
  }, [rows, settings, categoriesQuery.data, categoriesQuery.isLoading, categoriesQuery.isError]);

  const plan = useMemo<ProductCategoryPlan | null>(() => {
    if (!basePlan) return null;
    return {
      ...basePlan,
      nodes: basePlan.nodes.map((node) =>
        Object.prototype.hasOwnProperty.call(nameOverrides, node.key)
          ? { ...node, name: nameOverrides[node.key] ?? "", nameEdited: true }
          : node,
      ),
    };
  }, [basePlan, nameOverrides]);

  const planErrors = useMemo(
    () => (plan ? validateProductCategoryPlan(plan, rows) : []),
    [plan, rows],
  );

  useEffect(() => {
    onPlanChange(plan);
  }, [onPlanChange, plan]);

  const updateSettings = (patch: Partial<ProductCategoryInferenceSettings>) => {
    setSettings((current) => ({ ...current, ...patch }));
  };

  if (categoriesQuery.isLoading) {
    return (
      <section className="rounded-xl border p-4 text-sm text-muted-foreground">
        جارٍ تحميل التصنيفات الحالية للتحقق من التكرار…
      </section>
    );
  }

  if (categoriesQuery.isError || !categoriesQuery.data) {
    return (
      <section
        className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive"
        role="alert"
      >
        تعذّر قراءة التصنيفات الحالية. أوقفنا اعتماد الأصناف حتى لا ننشئ تصنيفات مكررة أو نربطها
        بمؤسسة أخرى. تحقق من تحديث قاعدة البيانات والصلاحيات.
        <button
          type="button"
          onClick={() => void categoriesQuery.refetch()}
          className="mr-2 rounded border px-2 py-1 text-xs font-bold"
        >
          إعادة المحاولة
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold">التصنيف التلقائي حسب رقم الصنف</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            معاينة فقط؛ لن يُنشأ أي تصنيف أو يُربط أي صنف قبل اعتماد الاستيراد.
          </p>
        </div>
        <label className="flex items-center gap-2 text-xs font-bold">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(event) => updateSettings({ enabled: event.target.checked })}
          />
          تفعيل الاقتراح التلقائي
        </label>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={settings.groupEnabled}
            disabled={!settings.enabled}
            onChange={(event) => updateSettings({ groupEnabled: event.target.checked })}
          />
          <strong>المجموعة الرئيسية</strong>
          <span className="text-muted-foreground">أول</span>
          <input
            type="number"
            min={1}
            max={9}
            value={settings.groupPrefixLength}
            disabled={!settings.enabled || !settings.groupEnabled}
            onChange={(event) => updateSettings({ groupPrefixLength: Number(event.target.value) })}
            className="h-8 w-16 rounded border bg-background px-2"
            aria-label="طول بادئة المجموعة"
          />
          <span>أرقام</span>
        </label>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={settings.subcategoryEnabled}
            disabled={!settings.enabled}
            onChange={(event) => updateSettings({ subcategoryEnabled: event.target.checked })}
          />
          <strong>التصنيف الفرعي</strong>
          <span className="text-muted-foreground">أول</span>
          <input
            type="number"
            min={1}
            max={9}
            value={settings.subcategoryPrefixLength}
            disabled={!settings.enabled || !settings.subcategoryEnabled}
            onChange={(event) =>
              updateSettings({ subcategoryPrefixLength: Number(event.target.value) })
            }
            className="h-8 w-16 rounded border bg-background px-2"
            aria-label="طول بادئة التصنيف الفرعي"
          />
          <span>أرقام</span>
        </label>
      </div>

      <details className="rounded-lg bg-muted/40 p-3">
        <summary className="cursor-pointer text-xs font-semibold">
          الكلمات المستبعدة والمرادفات
        </summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <strong>كلمات ووحدات تُستبعد من التحليل</strong>
            <textarea
              rows={5}
              value={settings.excludedWords}
              onChange={(event) => updateSettings({ excludedWords: event.target.value })}
              className="w-full rounded border bg-background p-2 font-normal"
              placeholder="كجم، ك، كيلو، 50…"
            />
          </label>
          <label className="space-y-1 text-xs">
            <strong>مرادفات: الاسم الموحد = الكلمات</strong>
            <textarea
              rows={5}
              value={settings.synonyms}
              onChange={(event) => updateSettings({ synonyms: event.target.value })}
              className="w-full rounded border bg-background p-2 font-normal"
              placeholder="القمح=قمح، بر، جشوش"
            />
          </label>
        </div>
      </details>

      {!plan ? (
        <p className="text-xs text-muted-foreground">جارٍ تجهيز معاينة التصنيفات…</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded bg-muted px-2 py-1">
              التصنيفات المقترحة: {plan.nodes.length}
            </span>
            <span className="rounded bg-muted px-2 py-1">
              أصناف مرتبطة: {plan.assignments.length}
            </span>
            <span className="rounded bg-muted px-2 py-1">
              لها تصنيف صريح: {plan.explicitCategoryRows}
            </span>
            <span className="rounded bg-muted px-2 py-1">
              صفوف تحتاج مراجعة: {plan.unassignedRows}
            </span>
          </div>

          {plan.unassignedProducts.length > 0 && (
            <div
              className="rounded-lg border border-amber-300/60 bg-amber-50/40 p-3 text-xs"
              role="status"
            >
              <strong>صفوف لم نتمكن من تصنيفها آليًا ({plan.unassignedProducts.length})</strong>
              <p className="mt-1 text-muted-foreground">
                لن نخمن لها مجموعة. صحّح رقم الصنف أو غيّر طول البادئة أو عيّن تصنيفًا صريحًا
                في الملف.
              </p>
              <ul className="mt-2 space-y-1">
                {plan.unassignedProducts.slice(0, 10).map((item, index) => (
                  <li
                    key={String(item.sku ?? "بدون") + "-" + index}
                    className="flex flex-wrap gap-2"
                  >
                    <span className="font-semibold">{item.sku || "بدون رقم"}</span>
                    <span>{item.name || "اسم غير متوفر"}</span>
                    <span className="text-amber-700">
                      {item.reason === "missing_sku"
                        ? "رقم الصنف مفقود"
                        : item.reason === "invalid_sku"
                          ? "الرقم مختلط أو غير رقمي"
                          : "الرقم أقصر من البادئة المحددة"}
                    </span>
                  </li>
                ))}
              </ul>
              {plan.unassignedProducts.length > 10 && (
                <p className="mt-1 text-muted-foreground">
                  وهناك {plan.unassignedProducts.length - 10} صفوف أخرى في الملف.
                </p>
              )}
            </div>
          )}

          {!plan.enabled && (
            <p className="text-xs text-muted-foreground">
              التصنيف التلقائي متوقف؛ سيُحافظ الاستيراد على التصنيفات الصريحة فقط.
            </p>
          )}

          {plan.errors.map((error) => (
            <p key={error} className="text-xs text-destructive">
              {error}
            </p>
          ))}

          {plan.nodes.map((node) => (
            <div
              key={node.key}
              className={`space-y-2 rounded-lg border p-3 ${node.level === "subcategory" ? "mr-4 bg-muted/20" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded bg-muted px-2 py-1 text-xs font-bold">
                  {node.level === "group" ? "مجموعة" : "فرعي"} · {node.skuPrefix}
                </span>
                <span className="text-xs text-muted-foreground">{node.productCount} صنف</span>
                {node.existingId && (
                  <span className="text-xs text-emerald-700">تصنيف موجود — سيُعاد استخدامه</span>
                )}
                {node.fallbackReason === "single_item" && (
                  <span className="text-xs text-amber-700">صنف واحد — راجع الاسم</span>
                )}
                {node.fallbackReason === "tie" && (
                  <span className="text-xs text-amber-700">تعادل — اختير أول مسمى</span>
                )}
                {node.fallbackReason === "no_signal" && (
                  <span className="text-xs text-destructive">لا كلمات دالة — يلزم إدخال اسم</span>
                )}
              </div>
              <label className="grid gap-1 text-xs sm:grid-cols-[110px_1fr] sm:items-center">
                <strong>اسم التصنيف بعد المراجعة</strong>
                <input
                  value={node.name}
                  onChange={(event) =>
                    setNameOverrides((current) => ({
                      ...current,
                      [node.key]: event.target.value,
                    }))
                  }
                  className="h-9 rounded border bg-background px-2 text-sm"
                />
              </label>
              <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                الأكثر تكراراً:
                {node.topTerms.length ? (
                  node.topTerms.map((term) => (
                    <span key={term.term} className="rounded bg-muted px-2 py-1">
                      {term.term} ({term.count})
                    </span>
                  ))
                ) : (
                  <span>لا توجد كلمات دالّة</span>
                )}
              </div>
              {node.existingName && node.existingName !== node.suggestedName && (
                <p className="text-[11px] text-muted-foreground">
                  المسمى المحفوظ: {node.existingName} · الاقتراح: {node.suggestedName}
                </p>
              )}
            </div>
          ))}

          {planErrors.length > 0 && (
            <div
              className="rounded-lg border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive"
              role="alert"
            >
              لا يمكن اعتماد التصنيفات قبل معالجة المراجعة: {planErrors[0]}
            </div>
          )}
        </>
      )}
    </section>
  );
}
