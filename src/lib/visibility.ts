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

/** Customer catalog no longer hides positive stock behind an optional minimum threshold. */
export function applyVisibility<T>(query: T, _v: VisibilitySettings): T {
  return query;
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
    if (product.stock_known !== true || !Number.isFinite(stock) || Math.floor(stock) < 1) {
      return false;
    }
    // Public catalog visibility is mandatory, not an optional administrator whitelist.
    if (product.is_customer_visible !== true) return false;
    return true;
  });
}
