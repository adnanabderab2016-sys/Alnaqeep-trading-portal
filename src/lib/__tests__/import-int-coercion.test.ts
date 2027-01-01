import { describe, it, expect } from "vitest";
import { normalizeRow } from "../import-upsert";

describe("تطبيع الأعمدة العددية قبل الكتابة", () => {
  it("يحافظ على دقة المخزون وخط الأساس الكسريين دون تقريب", () => {
    const r = normalizeRow(
      "products",
      { sku: " 10101010 ", stock: 34.25, stock_baseline: "143.875" } as any,
    ) as any;
    expect(r.stock).toBe(34.25);
    expect(r.stock_baseline).toBe("143.875");
    expect(r.sku).toBe("10101010");
  });

  it("يواصل تطبيع عتبة المخزون الصحيحة ويرفض النص غير الرقمي", () => {
    const r = normalizeRow(
      "products",
      { sku: "1", low_stock_threshold: "4.5" } as any,
    ) as any;
    expect(r.low_stock_threshold).toBe(5);
    expect(
      (normalizeRow("products", { sku: "2", low_stock_threshold: "غير محدد" } as any) as any)
        .low_stock_threshold,
    ).toBeNull();
  });

  it("الخلية الفارغة لا تصفّر المخزون", () => {
    expect((normalizeRow("products", { sku: "1", stock: "" } as any) as any).stock).toBeNull();
  });
});
