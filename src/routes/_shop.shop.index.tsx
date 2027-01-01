import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useCart } from "@/hooks/use-cart";
import { Package, Search as SearchIcon, ChevronLeft, Tag, Flame } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useVisibility, filterVisible } from "@/lib/visibility";
import { useLowStockSettings, getStockStatus } from "@/lib/stock-status";
import { useCategoryStrip } from "@/lib/ux/category-strip";
import { belongsToShopSkuGroup, buildShopSkuGroups } from "@/lib/ux/shop-sku-groups";
import { getMaxOrderableQuantity, getShopOrderBlockReason } from "@/lib/ux/shop-order-eligibility";
import type { ExistingProductCategory } from "@/lib/platform/product-category-inference";
import { readPending, writePending, flushPending, PENDING_QTY_MESSAGE } from "@/lib/ux/pending-qty";

export const Route = createFileRoute("/_shop/shop/")({
  component: ShopHome,
});

export interface ProductRow {
  id: string;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  image_url: string | null;
  stock: number;
  stock_known: boolean;
  unit: string | null;
  is_featured: boolean;
  category_id: string | null;
  is_customer_visible?: boolean | null;
  product_prices: { price: number }[];
}

function ShopHome() {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const { add } = useCart();
  const visibility = useVisibility();

  // مصدر واحد لمجموعات المتجر والأصناف: التجميع حسب بادئة SKU وليس category_id.
  const { data: catalog, isFetching } = useQuery({
    queryKey: ["shop-catalog", visibility],
    staleTime: 60_000,
    placeholderData: (previous) => previous,
    queryFn: async () => {
      const { data: categoryRows, error: categoryError } = await supabase
        .from("categories")
        .select("id,name,parent_id,sort_order,sku_prefix,sku_category_key")
        .order("sort_order");
      if (categoryError) throw categoryError;

      const pageSize = 500;
      const allRows: ProductRow[] = [];
      for (let offset = 0; ; offset += pageSize) {
        const { data: page, error } = await supabase
          .from("products")
          .select(
            "id,name,sku,barcode,image_url,stock,stock_known,unit,is_featured,category_id,is_customer_visible,product_prices(price)",
          )
          .eq("is_active", true)
          .eq("stock_known", true)
          .gte("stock", 1)
          .is("deleted_at", null)
          .order("sku", { ascending: true, nullsFirst: false })
          .range(offset, offset + pageSize - 1);
        if (error) throw error;
        const chunk = (page ?? []) as ProductRow[];
        allRows.push(...chunk);
        if (chunk.length < pageSize) break;
      }

      const visibleProducts = filterVisible(allRows, visibility);
      const groups = buildShopSkuGroups(
        visibleProducts.map((product) => ({ sku: product.sku, name: product.name })),
        (categoryRows ?? []) as ExistingProductCategory[],
      );
      return { products: visibleProducts, groups };
    },
  });

  const cats = catalog?.groups ?? [];
  const { activeCat, setActiveCat, stripRef, rtl } = useCategoryStrip(cats);
  const selectedGroup = cats.find((group) => group.id === activeCat);
  const products = selectedGroup
    ? (catalog?.products ?? []).filter((product) =>
        belongsToShopSkuGroup(product.sku, selectedGroup.prefix),
      )
    : (catalog?.products ?? []);

  /**
   * اعتماد تلقائي عند مغادرة القسم: أي كمية > 0 تُضاف للطلب مع إشعار بسيط.
   * الحقل الفارغ أو 0 لا يمنع التنقل ولا يُعتبر خطأ.
   */
  const commitPending = () => {
    // Leave queued entries untouched until the authoritative catalogue has loaded.
    if (!catalog) return;
    const productsById = new Map(catalog.products.map((product) => [product.id, product]));
    const n = flushPending(
      (item, qty) => add(item, qty),
      (id) => {
        const product = productsById.get(id);
        if (!product) return undefined;
        const blocked = getShopOrderBlockReason({
          stock_known: product.stock_known,
          stock: product.stock,
          is_customer_visible: product.is_customer_visible,
        });
        if (blocked) return undefined;
        return {
          productId: product.id,
          sku: product.sku,
          barcode: product.barcode,
          name: product.name,
          price: product.product_prices[0]?.price ?? 0,
          image: product.image_url,
          unit: product.unit || "قطعة",
          maxQuantity: getMaxOrderableQuantity(product.stock),
        };
      },
    );
    if (n > 0) toast.success(n === 1 ? PENDING_QTY_MESSAGE : `${PENDING_QTY_MESSAGE} (${n} أصناف)`);
  };

  // اعتماد تلقائي أيضًا عند مغادرة الشاشة كليًا (منتج آخر، سلة، أي مسار).
  const commitRef = useRef(commitPending);
  commitRef.current = commitPending;
  useEffect(
    () => () => {
      commitRef.current();
    },
    [],
  );

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return;
    commitPending();
    nav({ to: "/shop/search", search: { q } as any });
  };

  const activeName = selectedGroup?.name ?? "كل الأصناف";

  return (
    <div className="space-y-5 animate-float-up">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-3xl bg-hero-gradient text-primary-foreground shadow-soft">
        <div className="absolute inset-0 opacity-20 bg-[radial-gradient(circle_at_15%_20%,white,transparent_40%),radial-gradient(circle_at_85%_80%,white,transparent_45%)]" />
        <div className="absolute -top-6 -left-6 w-32 h-32 rounded-full bg-gold/30 blur-2xl" />
        <div className="relative p-5 sm:p-6">
          <div className="flex items-center gap-2 text-[11px] font-bold tracking-wide">
            <span className="bg-gold text-primary px-2 py-0.5 rounded-full shadow-gold">
              تجارة الجملة
            </span>
            <span className="opacity-80">أسعار خاصة للتجار</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold mt-3 leading-tight">
            أهلاً بك في بوابة النقيب
          </h2>
          <p className="text-sm opacity-90 mt-1">تصفّح، أضف للطلب، وأرسل طلبك بضغطة واحدة.</p>

          <form
            onSubmit={submitSearch}
            className="mt-4 flex items-center gap-2 bg-white/95 text-foreground rounded-2xl p-1.5 pr-4 shadow-card"
          >
            <SearchIcon className="w-4 h-4 text-primary shrink-0" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="ابحث عن صنف، رقم صنف، أو باركود…"
              className="flex-1 min-w-0 h-9 bg-transparent text-sm focus:outline-none placeholder:text-muted-foreground"
            />
            <button
              type="submit"
              className="h-9 px-3 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-90 transition"
            >
              بحث
            </button>
          </form>
        </div>
      </section>

      {/* Single source of truth for categories: main groups only */}
      <section className="sticky top-0 z-20 -mx-4 px-4 py-2 bg-background/90 backdrop-blur border-b">
        <div
          ref={stripRef}
          dir={rtl ? "rtl" : "ltr"}
          className="overflow-x-auto scrollbar-none -mx-1 px-1 snap-x snap-mandatory"
          style={{
            WebkitOverflowScrolling: "touch",
            scrollBehavior: "smooth",
            overscrollBehaviorX: "contain",
          }}
        >
          <div className="flex gap-2 min-w-min">
            <CatChip
              label="الكل"
              active={!selectedGroup}
              onClick={() => {
                commitPending();
                setActiveCat(null);
              }}
            />
            {cats.map((group) => (
              <CatChip
                key={group.id}
                label={group.name + " (" + group.productCount + ")"}
                active={activeCat === group.id}
                onClick={() => {
                  commitPending();
                  setActiveCat(group.id);
                }}
              />
            ))}
          </div>
        </div>
      </section>

      {/* Products */}
      <section>
        <SectionHeader icon={<Tag className="w-4 h-4" />} title={activeName || "الأصناف"} />
        <div className={`transition-opacity ${isFetching ? "opacity-60" : "opacity-100"}`}>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 mt-3">
            {(products ?? []).map((p) => (
              <ProductCard key={p.id} p={p} />
            ))}
          </div>
          {products && products.length === 0 && (
            <p className="text-center text-muted-foreground py-8 text-sm">
              لا توجد أصناف في هذه المجموعة
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

function CatChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-active={active}
      onClick={onClick}
      className={`shrink-0 snap-start px-4 h-9 rounded-full text-[13px] font-bold border transition whitespace-nowrap ${
        active
          ? "bg-primary text-primary-foreground border-primary shadow-soft"
          : "bg-card hover:bg-muted border-border"
      }`}
    >
      {label}
    </button>
  );
}

function SectionHeader({
  icon,
  title,
  subtitle,
  actionTo,
  actionLabel,
  highlight,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  actionTo?: string;
  actionLabel?: string;
  highlight?: boolean;
}) {
  return (
    <div className="flex items-end justify-between gap-3">
      <div className="flex items-center gap-2.5 min-w-0">
        <div
          className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${highlight ? "bg-gold-gradient text-primary shadow-gold" : "bg-primary/10 text-primary"}`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <h3 className="font-extrabold text-base leading-tight truncate">{title}</h3>
          {subtitle && <p className="text-[11px] text-muted-foreground truncate">{subtitle}</p>}
        </div>
      </div>
      {actionTo && actionLabel && (
        <Link
          to={actionTo as any}
          className="text-xs font-bold text-primary hover:underline flex items-center gap-0.5 shrink-0"
        >
          {actionLabel} <ChevronLeft className="w-3.5 h-3.5" />
        </Link>
      )}
    </div>
  );
}

export function ProductGrid({ items }: { items: ProductRow[] }) {
  if (!items.length)
    return <p className="text-center text-muted-foreground py-6 text-sm">لا توجد منتجات</p>;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-3">
      {items.map((p) => (
        <ProductCard key={p.id} p={p} />
      ))}
    </div>
  );
}

export function ProductCard({ p, compact }: { p: ProductRow; compact?: boolean }) {
  const { add } = useCart();
  const [qty, setQty] = useState<string>("");

  const lowStock = useLowStockSettings();
  // السعر مصدره صف السعر الذي تسمح RLS للعميل برؤيته فقط.
  const price = p.product_prices[0]?.price ?? 0;
  const orderBlockReason = getShopOrderBlockReason({
    stock_known: p.stock_known,
    stock: p.stock,
    is_customer_visible: p.is_customer_visible,
  });
  const canOrder = orderBlockReason === null;
  const maxQuantity = getMaxOrderableQuantity(p.stock);

  // امسح أي كمية مؤقتة قديمة عندما يكون الرصيد مجهولًا أو السعر غير معتمد.
  useEffect(() => {
    if (!canOrder) {
      setQty("");
      writePending(p.id, "");
      return;
    }
    const value = Number(readPending()[p.id] ?? "");
    setQty(value > 0 ? String(Math.min(value, maxQuantity)) : "");
  }, [p.id, canOrder]);

  const snapshot = () => ({
    productId: p.id,
    sku: p.sku,
    barcode: p.barcode,
    name: p.name,
    price,
    image: p.image_url,
    unit: p.unit || "قطعة",
    maxQuantity,
  });

  const changeQty = (value: string) => {
    if (!canOrder) return;
    const parsed = Number(value.replace(/\D/g, ""));
    const v = parsed > 0 ? String(Math.min(parsed, maxQuantity)) : "";
    if (parsed > maxQuantity) toast.warning(`الحد المتاح لهذا الصنف ${maxQuantity} ${p.unit || "وحدة"}`);
    setQty(v);
    // القيمة الفارغة أو 0 تُمسح من المخزن ولا تُعتبر خطأ.
    writePending(p.id, v, snapshot());
  };

  const addProduct = () => {
    if (orderBlockReason) return toast.error(orderBlockReason);
    const n = Number(qty || 0);
    if (!n) return toast.error("حدّد الكمية أولاً");
    if (n > maxQuantity) return toast.error(`الحد المتاح لهذا الصنف ${maxQuantity} ${p.unit || "وحدة"}`);
    add(snapshot(), n);
    setQty("");
    writePending(p.id, "");
    toast.success("تمت الإضافة للطلب");
  };

  const status = getStockStatus(p as any, lowStock);

  return (
    <div className="group relative bg-card border rounded-2xl overflow-hidden hover:shadow-soft hover:-translate-y-0.5 transition-all duration-200">
      {p.is_featured && (
        <div className="absolute top-2 right-2 z-10 flex items-center gap-1 bg-gold-gradient text-primary text-[10px] font-extrabold px-2 py-0.5 rounded-full shadow-gold">
          <Flame className="w-3 h-3" /> مميز
        </div>
      )}
      <span
        className={`absolute top-2 left-2 z-10 text-[10px] font-bold px-2 py-0.5 rounded-full ring-1 ${status.cls}`}
      >
        {status.label}
      </span>

      <div className="block aspect-square bg-muted overflow-hidden">
        {p.image_url ? (
          <img
            src={p.image_url}
            alt={p.name}
            loading="lazy"
            className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-ivory-gradient">
            <Package className="w-10 h-10 text-muted-foreground" />
          </div>
        )}
      </div>

      <div className={`p-2.5 ${compact ? "space-y-2" : "space-y-2.5"}`}>
        {/* اسم الصنف أسفل الصورة — واضح وبسطرين كحد أقصى دون اقتطاع الكلمات */}
        <div
          title={p.name}
          className="block font-bold text-[14px] leading-6 line-clamp-2 min-h-[3rem] break-words text-center"
        >
          {p.name}
        </div>

        <div className="flex items-stretch gap-1.5">
          <input
            value={qty}
            onChange={(e) => changeQty(e.target.value)}
            onFocus={(e) => e.currentTarget.select()}
            onKeyDown={(e) => {
              if (e.key === "Enter") addProduct();
            }}
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            name={`qty-${p.id}`}
            data-form-type="other"
            data-lpignore="true"
            data-1p-ignore="true"
            placeholder="الكمية"
            aria-label="الكمية"
            max={maxQuantity}
            disabled={!canOrder}
            className={`w-16 shrink-0 h-10 rounded-md border text-center text-sm font-bold focus:outline-none focus:ring-2 transition disabled:cursor-not-allowed disabled:opacity-50 ${
              Number(qty) > 0 && canOrder
                ? "border-teal-400 bg-teal-50 text-teal-900 ring-2 ring-teal-300/50 focus:ring-teal-400"
                : "bg-background focus:ring-primary/40"
            }`}
          />
          <button
            type="button"
            onClick={addProduct}
            disabled={!canOrder}
            className={`flex-1 min-w-0 h-10 rounded-md text-[12px] font-extrabold flex items-center justify-center disabled:cursor-not-allowed disabled:opacity-50 hover:opacity-90 active:scale-[0.98] transition ${
              Number(qty) > 0 && canOrder
                ? "animate-add-glow bg-teal-600 text-white ring-2 ring-teal-300 shadow-md"
                : "bg-primary text-primary-foreground"
            }`}
          >
            {orderBlockReason
              ? !p.stock_known
                ? "المخزون غير مؤكد"
                : p.stock <= 0
                  ? "غير متوفر"
                  : "إضافة للطلبية"
              : Number(qty) > 0
                ? `اعتماد الكمية (${Number(qty)})`
                : "إضافة للطلبية"}
          </button>
        </div>
      </div>
    </div>
  );
}
