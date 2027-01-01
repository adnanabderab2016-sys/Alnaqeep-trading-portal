import { describe, expect, it } from "vitest";
import { normalizeRow } from "../import-upsert";

describe("تطبيع الأعمدة العددية قبل الكتابة", () => {
  it("يحافظ على دقة المخزون وخط الأساس الكسريين دون تقريب", () => {
    const row = normalizeRow("products", {
      sku: " 10101010 ",
      stock: 34.25,
      stock_baseline: "143.875",
    });

    expect(row.stock).toBe(34.25);
    expect(row.stock_baseline).toBe("143.875");
    expect(row.sku).toBe("10101010");
  });

  it("يواصل تطبيع عتبة المخزون الصحيحة ويرفض النص غير الرقمي", () => {
    const validRow = normalizeRow("products", {
      sku: "1",
      low_stock_threshold: "4.5",
    });
    const invalidRow = normalizeRow("products", {
      sku: "2",
      low_stock_threshold: "غير محدد",
    });

    expect(validRow.low_stock_threshold).toBe(5);
    expect(invalidRow.low_stock_threshold).toBeNull();
  });

  it("الخلية الفارغة لا تصفّر المخزون", () => {
    const row = normalizeRow("products", { sku: "1", stock: "" });
    expect(row.stock).toBeNull();
  });
});
