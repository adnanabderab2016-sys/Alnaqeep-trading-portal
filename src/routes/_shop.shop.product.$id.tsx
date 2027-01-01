import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useParams } from "@tanstack/react-router";
import { Package, Minus, Plus, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useCart } from "@/hooks/use-cart";
import { supabase } from "@/integrations/supabase/client";
import { useVisibility } from "@/lib/visibility";
import { getStockStatus, useLowStockSettings } from "@/lib/stock-status";
import { getMaxOrderableQuantity, getShopOrderBlockReason } from "@/lib/ux/shop-order-eligibility";

export const Route = createFileRoute("/_shop/shop/product/$id")({
  component: ProductDetail,
});

function ProductDetail() {
  const { id } = useParams({ from: "/_shop/shop/product/$id" });
  const { add } = useCart();
  const nav = useNavigate();
  const [qty, setQty] = useState(1);
  const visibility = useVisibility();
  const lowStock = useLowStockSettings();

  const { data: p, isLoading } = useQuery({
    queryKey: ["product", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("products")
        .select(
          "id,name,sku,barcode,description,image_url,stock,stock_known,unit,is_customer_visible,product_prices(price),categories(name)",
        )
        .eq("id", id)
        .eq("is_active", true)
        .eq("stock_known", true)
        .eq("is_customer_visible", true)
        .gte("stock", 1)
        .is("deleted_at", null)
        .maybeSingle();

      if (error) throw error;
      return data;
    },
  });

  if (isLoading) {
    return <div className="text-center py-10 text-muted-foreground">جارٍ التحميل...</div>;
  }
  if (!p) return <div className="text-center py-10">المنتج غير موجود</div>;

  const hiddenByRules =
    (visibility.use_min_stock &&
      p.stock_known === true &&
      Number(p.stock ?? 0) < visibility.min_stock) ||
    (visibility.use_whitelist && !p.is_customer_visible);

  if (hiddenByRules) {
    return <div className="text-center py-10 text-muted-foreground">المنتج غير متاح حالياً</div>;
  }

  // السعر لا يُعرض للعميل؛ الخادم يحدد السعر الأساسي أو سعر الفئة عند إرسال الطلب.
  const status = getStockStatus(p, lowStock);
  const orderBlockReason = getShopOrderBlockReason({
    stock_known: p.stock_known,
    stock: p.stock,
    is_customer_visible: p.is_customer_visible,
  });
  const canOrder = orderBlockReason === null;
  const maxQuantity = getMaxOrderableQuantity(p.stock);

  const addToCart = () => {
    if (orderBlockReason) return toast.error(orderBlockReason);
    add(
      {
        productId: p.id,
        sku: p.sku,
        barcode: p.barcode,
        name: p.name,
        price: 0,
        image: p.image_url,
        unit: p.unit || "قطعة",
        maxQuantity,
      },
      qty,
    );
    toast.success("تمت الإضافة للطلب");
  };

  return (
    <div className="space-y-4">
      <div className="bg-card rounded-2xl overflow-hidden border shadow-card">
        <div className="aspect-square bg-muted">
          {p.image_url ? (
            <img src={p.image_url} alt={p.name} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Package className="w-16 h-16 text-muted-foreground" />
            </div>
          )}
        </div>
        <div className="p-5 space-y-3">
          {p.categories?.name && (
            <div className="inline-block text-xs bg-accent text-accent-foreground px-2 py-0.5 rounded-full">
              {p.categories.name}
            </div>
          )}
          <h1 className="text-2xl font-extrabold">{p.name}</h1>
          {p.description && (
            <p className="text-muted-foreground text-sm leading-relaxed">{p.description}</p>
          )}
          <div className="flex items-baseline justify-between border-t pt-3">
            <div>
              <div className="text-sm font-bold">الوحدة: {p.unit || "قطعة"}</div>
              <div className="text-xs text-muted-foreground">
                تُحتسب الأسعار تلقائياً عند اعتماد الطلب
              </div>
            </div>
            <span className={`text-xs font-bold px-2.5 py-1 rounded-full ring-1 ${status.cls}`}>
              {status.label}
            </span>
          </div>
          <div className="flex items-center gap-3 pt-2">
            <div className="flex items-center border rounded-lg overflow-hidden">
              <button
                type="button"
                disabled={!canOrder || qty <= 1}
                onClick={() => setQty(Math.max(1, qty - 1))}
                className="p-2 hover:bg-muted disabled:opacity-50"
              >
                <Minus className="w-4 h-4" />
              </button>
              <input
                type="number"
                min={1}
                max={maxQuantity}
                value={qty}
                disabled={!canOrder}
                onChange={(event) =>
                  setQty(Math.max(1, Math.min(maxQuantity, Number(event.target.value) || 1)))
                }
                className="w-14 text-center bg-transparent focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => setQty(Math.min(maxQuantity, qty + 1))}
                disabled={!canOrder || qty >= maxQuantity}
                className="p-2 hover:bg-muted disabled:opacity-50"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={addToCart}
              disabled={!canOrder}
              className="flex-1 h-11 bg-primary text-primary-foreground rounded-lg font-semibold hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-2"
            >
              <ShoppingCart className="w-4 h-4" />
              {orderBlockReason
                ? !p.stock_known
                  ? "المخزون غير مؤكد"
                  : p.stock <= 0
                    ? "غير متوفر"
                    : "غير متاح للطلب"
                : "أضف للطلب"}
            </button>
          </div>
          {orderBlockReason && (
            <p className="text-xs text-muted-foreground text-center" role="status">
              {orderBlockReason}
            </p>
          )}
          <button
            onClick={() => nav({ to: "/shop/cart" })}
            className="w-full h-10 border border-primary text-primary rounded-lg font-semibold hover:bg-primary/10"
          >
            الذهاب للطلب
          </button>
        </div>
      </div>
    </div>
  );
}
