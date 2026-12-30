import { describe, expect, it } from "vitest";
import {
  assertImportJobFullyWritten,
  assertProductPricesPersisted,
  type ProductPriceRow,
} from "@/lib/platform/product-prices";
import type { ImportJobResult } from "@/lib/import-upsert";

const baseResult: ImportJobResult = {
  jobId: "job-price-1",
  written: 3,
  inserted: 3,
  updated: 0,
  deduped: 0,
  failed: 0,
  read: 3,
  durationMs: 20,
  status: "completed",
};

const prices: ProductPriceRow[] = [
  { product_id: "product-1", tier: "wholesale_wholesale", price: 4500 },
  { product_id: "product-1", tier: "wholesale", price: 4600 },
  { product_id: "product-1", tier: "retail", price: 4700 },
];

describe("product price persistence guards", () => {
  it("accepts a complete import result", () => {
    expect(() => assertImportJobFullyWritten(baseResult, 3, "حفظ الأسعار")).not.toThrow();
  });

  it("rejects a completed job when all price rows failed", () => {
    expect(() =>
      assertImportJobFullyWritten(
        { ...baseResult, written: 0, inserted: 0, failed: 3 },
        3,
        "حفظ الأسعار",
      ),
    ).toThrow(/لم يكتمل حفظ الأسعار/);
  });

  it("rejects partial writes even when the import job status says completed", () => {
    expect(() =>
      assertImportJobFullyWritten(
        { ...baseResult, written: 2, inserted: 2, failed: 0 },
        3,
        "حفظ الأسعار",
      ),
    ).toThrow(/2 من 3/);
  });

  it("accounts for rows deduplicated by the import engine", () => {
    expect(() =>
      assertImportJobFullyWritten(
        { ...baseResult, read: 4, deduped: 1 },
        4,
        "حفظ الأسعار",
      ),
    ).not.toThrow();
  });

  it("confirms the exact tier values read back from the database", () => {
    expect(() =>
      assertProductPricesPersisted(prices, [
        { ...prices[0], price: "4500.00" },
        prices[1],
        prices[2],
      ]),
    ).not.toThrow();
  });

  it("rejects a missing persisted tier", () => {
    expect(() => assertProductPricesPersisted(prices, prices.slice(0, 2))).toThrow(
      /لم يتم تأكيد حفظ جميع أسعار البيع/,
    );
  });

  it("rejects a persisted price that differs from the submitted value", () => {
    expect(() =>
      assertProductPricesPersisted(prices, [
        prices[0],
        prices[1],
        { ...prices[2], price: 4600 },
      ]),
    ).toThrow(/القيمة المختلفة/);
  });
});
