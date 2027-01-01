import { useQuery } from "@tanstack/react-query";
import { settingsQuery } from "@/lib/settings/use-settings";

export interface VisibilitySettings {
  use_min_stock: boolean;
  min_stock: number;
  use_whitelist: boolean;
}

const DEFAULTS: VisibilitySettings = {
  use_min_stock: false,
  min_stock: 0,
  use_whitelist: false,
};

/**
 * إعدادات إظهار المنتجات للعميل.
 * المرحلة السادسة (بند 7-4): مشتقة من استعلام الإعدادات الموحّد.
 */
export function useVisibility(): VisibilitySettings {
  const { data } = useQuery(settingsQuery);
  if (!data) return DEFAULTS;
  return {
    use_min_stock: !!data.visibility_use_min_stock,
    min_stock: Number(data.visibility_min_stock ?? 0),
    use_whitelist: !!data.visibility_use_whitelist,
  };
}

/** Apply visibility filters to a Supabase products query builder. */
export function applyVisibility<T extends { gt(column: string, value: number): T }>(
  query: T,
  v: VisibilitySettings,
): T {
  if (!v.use_min_stock) return query;
  // Unknown stock is handled by in-memory filtering; the SQL builder only sees verified stock.
  return query.gt("stock", Math.max(0, v.min_stock - 1) === 0 ? -1 : v.min_stock - 1);
}

/** Filter an in-memory list of products against visibility settings. */
export function filterVisible<
  T extends {
    stock?: number | null;
    stock_known?: boolean | null;
    is_customer_visible?: boolean | null;
  },
>(items: T[] | null | undefined, v: VisibilitySettings): T[] {
  const list = items ?? [];
  return list.filter((product) => {
    // The customer catalog is strictly in-stock only. A positive but unverified
    // number is not orderable, and fractional balances below one full sales unit
    // cannot be selected because order quantities are integer units.
    const stock = Number(product.stock ?? 0);
    if (product.stock_known !== true || !Number.isFinite(stock) || Math.floor(stock + 0.000001) < 1) {
      return false;
    }
    // Public catalog visibility is mandatory, not an optional administrator whitelist.
    if (product.is_customer_visible !== true) return false;
    if (v.use_min_stock && stock < v.min_stock) return false;
    return true;
  });
}
