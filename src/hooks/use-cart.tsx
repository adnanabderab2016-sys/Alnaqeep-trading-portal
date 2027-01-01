import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

export interface CartItem {
  productId: string;
  sku?: string | null;
  barcode?: string | null;
  name: string;
  price: number;
  image: string | null;
  quantity: number;
  unit: string;
  /** Last verified whole-unit availability, refreshed from the catalog before adding. */
  maxQuantity?: number;
}

interface CartCtx {
  items: CartItem[];
  add: (item: Omit<CartItem, "quantity">, qty?: number) => void;
  update: (id: string, qty: number) => void;
  remove: (id: string) => void;
  clear: () => void;
  total: number;
  count: number;
}

const Ctx = createContext<CartCtx | undefined>(undefined);
const KEY = "alamri_cart_v1";

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    try {
      const raw = typeof window !== "undefined" ? localStorage.getItem(KEY) : null;
      if (raw) setItems(JSON.parse(raw));
    } catch {}
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(items));
    } catch {}
  }, [items, hydrated]);

  const add: CartCtx["add"] = (item, qty = 1) => {
    const safeQty =
      typeof item.maxQuantity === "number"
        ? Math.min(Math.max(0, Math.floor(qty)), Math.max(0, Math.floor(item.maxQuantity)))
        : Math.max(0, Math.floor(qty));
    if (safeQty <= 0) return;
    setItems((prev) => {
      const existing = prev.find((p) => p.productId === item.productId);
      if (existing) {
        // منع التكرار وتقييد الكمية بالرصيد المعتمد الممرر من الكتالوج.
        return prev.map((p) =>
          p.productId === item.productId ? { ...p, ...item, quantity: safeQty } : p,
        );
      }
      return [...prev, { ...item, quantity: safeQty }];
    });
  };
  const update = (id: string, qty: number) => {
    if (qty <= 0) return remove(id);
    setItems((prev) =>
      prev.flatMap((p) => {
        if (p.productId !== id) return [p];
        const safeQty =
          typeof p.maxQuantity === "number"
            ? Math.min(Math.floor(qty), Math.floor(p.maxQuantity))
            : Math.floor(qty);
        return safeQty > 0 ? [{ ...p, quantity: safeQty }] : [];
      }),
    );
  };
  const remove = (id: string) => setItems((prev) => prev.filter((p) => p.productId !== id));
  const clear = () => setItems([]);

  const total = items.reduce((s, i) => s + i.price * i.quantity, 0);
  const count = items.length;

  return (
    <Ctx.Provider value={{ items, add, update, remove, clear, total, count }}>
      {children}
    </Ctx.Provider>
  );
}

export function useCart() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useCart must be inside CartProvider");
  return c;
}
