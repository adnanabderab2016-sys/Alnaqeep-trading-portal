import { describe, it, expect } from "vitest";
import {
  normalizeMatchKey,
  looseMatchKey,
  cleanKeyValue,
  compositeKey,
} from "@/lib/platform/match-key";
import { normalizeRow, dedupeRows } from "@/lib/import-upsert";
import { BUILTIN_TEMPLATES, detectTemplate } from "@/lib/platform/templates";
import { runSandbox } from "@/lib/platform/sandbox";
import { DEFAULT_SYSTEM_CONFIG } from "@/lib/config/system-config";

describe("تطبيع مفاتيح المطابقة", () => {
  it("يوحّد المسافات الخفية والأرقام العربية وحالة الأحرف", () => {
    expect(normalizeMatchKey(" ١٠١٠٣٠٠٣\u200f ")).toBe("10103003");
    expect(normalizeMatchKey("sku-a1")).toBe(normalizeMatchKey("SKU-A1 "));
  });

  it("المطابقة المتساهلة تتجاهل الأصفار البادئة والفواصل", () => {
    expect(looseMatchKey("0010103003")).toBe("10103003");
    expect(looseMatchKey("10-103.003")).toBe("10103003");
  });

  it("cleanKeyValue لا يغيّر حالة الأحرف", () => {
    expect(cleanKeyValue(" sku-A1 ")).toBe("sku-A1");
    expect(cleanKeyValue(10103003)).toBe("10103003");
  });

  it("compositeKey يبني مفتاحًا مركّبًا مطبّعًا", () => {
    expect(compositeKey({ sku: " a1 ", warehouse: "W1" }, ["sku", "warehouse"])).toBe("A1\u0001W1");
  });
});

describe("محرك الاستيراد — المفاتيح نصية دائمًا", () => {
  it("رقم الصنف الرقمي يتحول إلى نص منظّف", () => {
    const r = normalizeRow("products", { sku: 10103003, stock: 5 });
    expect(r.sku).toBe("10103003");
  });

  it("الاختلاف بحالة الأحرف/المسافات يُعد صفًا واحدًا", () => {
    const rows = [
      { sku: "A-1", stock: 1 },
      { sku: " a-1 ", stock: 7 },
    ].map((r) => normalizeRow("products", r));
    const { unique, duplicated } = dedupeRows("products", rows);
    expect(duplicated).toBe(1);
    expect(unique).toHaveLength(1);
  });
});

describe("قالب أرصدة المخزون", () => {
  it("لا يختار قالب الأصناف عند غياب الاسم والوحدة الإلزاميين", () => {
    const hit = detectTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "الرصيد"]);
    expect(hit).toBeNull();
  });

  it("يوجه ملف الصنف المكتمل إلى قالب أرصدة المخزون", () => {
    const hit = detectTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "اسم الصنف", "الوحدة", "الرصيد"]);
    expect(hit?.template.key).toBe("onyx.stock");
    expect(hit?.template.targetTable).toBe("products");
  });

  it("يوجه ملف دليل الأصناف بلا أرصدة أو أسعار بيع إلى قالب الأصناف العام", () => {
    const headers = [
      "م",
      "رقم المجموعة",
      "رقم الصنف",
      "اسم الصنف",
      "الوحدة",
      "العبوه",
      "وحدة رئيسية",
      "التكلفة الأولية",
      "رقم المجموعة (2)",
      "المجموعات الفرعية",
      "نوع الصنف",
      "الاسم الأجنبي",
      "رقم الباركود",
    ];
    const hit = detectTemplate(BUILTIN_TEMPLATES, headers);
    expect(hit?.template.key).toBe("products.master");
  });

  it("يحسب مفتاح الصنف بعد ربط عنوان Excel الرسمي ولا يوقف ملف الأصناف الجديدة خطأً", () => {
    const template = BUILTIN_TEMPLATES.find((item) => item.key === "onyx.stock")!;
    const rawRows = [
      { "رقم الصنف": 10101001, "اسم الصنف": "قمح استرالي", الوحدة: "كيس", الرصيد: 12 },
      { "رقم الصنف": 10101002, "اسم الصنف": "قمح الخريف", الوحدة: "كيس", الرصيد: 8 },
      { "رقم الصنف": 10101002, "اسم الصنف": "قمح الخريف", الوحدة: "كيس", الرصيد: 9 },
    ];
    const headers = Object.keys(rawRows[0]!);
    const sandbox = runSandbox({
      template,
      headers,
      rawRows,
      policy: "update",
      security: DEFAULT_SYSTEM_CONFIG.import.security,
      qualityMinScore: 0,
      maxRows: 1000,
    });

    expect(sandbox.missingRequired).toEqual([]);
    expect(sandbox.quality.missingKeyValues).toBe(0);
    expect(sandbox.quality.rowsValid).toBe(3);
    expect(sandbox.duplicates).toBe(1);
    expect(sandbox.rows).toHaveLength(2);
    expect(sandbox.rows.find((row) => String(row.sku) === "10101002")?.stock).toBe(9);
    expect(sandbox.quality.score).toBeGreaterThanOrEqual(90);
    expect(sandbox.dqs.decision).toBe("approve");
    expect(sandbox.canApply).toBe(true);
  });

  it("يرفض صفوف الأصناف الجديدة التي تفتقد الاسم أو الوحدة أو الرصيد", () => {
    const template = BUILTIN_TEMPLATES.find((item) => item.key === "onyx.stock")!;
    const rawRows = [
      { "رقم الصنف": 10101003, "اسم الصنف": "قمح", الوحدة: "", الرصيد: "" },
    ];
    const headers = Object.keys(rawRows[0]!);
    const sandbox = runSandbox({
      template,
      headers,
      rawRows,
      policy: "update",
      security: DEFAULT_SYSTEM_CONFIG.import.security,
      qualityMinScore: 0,
      maxRows: 1000,
    });

    expect(sandbox.rejected).toHaveLength(1);
    expect(sandbox.rejected[0]?.reason).toContain("missing:unit,stock");
    expect(sandbox.canApply).toBe(false);
  });

  it("وجود عمود المخزن يوجّه الملف إلى اللقطة التحليلية", () => {
    const hit = detectTemplate(BUILTIN_TEMPLATES, ["رقم الصنف", "المخزن", "الكمية"]);
    expect(hit?.template.targetTable).toBe("ai_stock_snapshot");
  });
});
