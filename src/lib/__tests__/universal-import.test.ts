/**
 * محرك الاستيراد الموحّد الشامل (Universal Import Engine) — اختبارات القاموس والمطابقة.
 */
import { describe, it, expect } from "vitest";
import {
  FIELD_DICTIONARY,
  matchHeader,
  matchHeaders,
  normalizeKey,
  officialLabel,
  coerceValue,
} from "@/lib/platform/fields";
import { aoaToTable } from "@/lib/platform/readers";
import {
  BUILTIN_TEMPLATES,
  mapHeaders,
  applyTemplate,
  withProductPriceTierColumns,
} from "@/lib/platform/templates";

describe("قاموس الحقول الرسمي", () => {
  it("يوفر قالب أرصدة المخزون خيارات ربط واضحة لفئات السعر", () => {
    const stock = BUILTIN_TEMPLATES.find((t) => t.key === "onyx.stock")!;
    const fields = stock.columns.map((column) => column.field);
    expect(stock.version).toBe(4);
    expect(fields).toContain("price_wholesale_wholesale");
    expect(fields).toContain("price_wholesale");
    expect(fields).toContain("price_retail");

    const headers = ["رقم الصنف", "اسم الصنف", "الوحدة", "الرصيد", "السعر"];
    const priceTemplate = withProductPriceTierColumns(stock);
    const { map, unmatched } = mapHeaders(priceTemplate, headers);
    expect(map["رقم الصنف"]).toBe("sku");
    expect(map["الرصيد"]).toBe("stock");
    const priceMapping = map;
    expect(priceMapping["السعر"]).toBe("price_wholesale_wholesale");
    expect(unmatched).not.toContain("السعر");
    const staleLearned = mapHeaders(priceTemplate, headers, {
      [normalizeKey("السعر")]: "price_wholesale",
    }).map;
    expect(staleLearned["السعر"]).toBe("price_wholesale_wholesale");

    const mapped = applyTemplate(
      priceTemplate,
      { "رقم الصنف": "A-114", السعر: "١١٤٠٠" },
      priceMapping,
    );
    expect(mapped.price_wholesale_wholesale).toBe(11400);
    expect(mapped.price_wholesale).toBeUndefined();
    expect(mapped.price_retail).toBeUndefined();

    const explicitlyTiered = mapHeaders(priceTemplate, [
      "رقم الصنف",
      "سعر الجملة",
      "سعر التجزئة",
    ]).map;
    expect(explicitlyTiered["سعر الجملة"]).toBe("price_wholesale");
    expect(explicitlyTiered["سعر التجزئة"]).toBe("price_retail");
  });

  it("adds the three price choices to legacy product stock templates and maps 11,400 only to the selected tier", () => {
    const stock = BUILTIN_TEMPLATES.find((t) => t.key === "onyx.stock")!;
    const legacyTemplate = {
      ...stock,
      columns: stock.columns.filter((column) => !column.field.startsWith("price_")),
    };
    const normalized = withProductPriceTierColumns(legacyTemplate);
    const fields = normalized.columns.map((column) => column.field);

    expect(fields).toContain("price_wholesale_wholesale");
    expect(fields).toContain("price_wholesale");
    expect(fields).toContain("price_retail");

    const headers = ["رقم الصنف", "السعر"];
    const mapping = mapHeaders(normalized, headers).map;
    expect(mapping["السعر"]).toBe("price_wholesale_wholesale");
    const mapped = applyTemplate(
      normalized,
      { "رقم الصنف": "10101010", السعر: "١١٤٠٠" },
      mapping,
    );
    expect(mapped.sku).toBe("10101010");
    expect(mapped.price_wholesale_wholesale).toBe(11400);
    expect(mapped.price_wholesale).toBeUndefined();
    expect(mapped.price_retail).toBeUndefined();
  });

  it("لا توجد معرّفات مكررة", () => {
    const ids = FIELD_DICTIONARY.map((f) => f.field);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("الأسماء الرسمية معتمدة", () => {
    expect(officialLabel("sku")).toBe("رقم الصنف");
    expect(officialLabel("price_wholesale_wholesale")).toBe("السعر الأساسي");
    expect(officialLabel("price_retail")).toBe("سعر التجزئة");
  });
});

describe("التطبيع والمطابقة الذكية", () => {
  it("يوحّد التشكيل والألف والياء والأرقام العربية والرموز", () => {
    expect(normalizeKey("رقـم الصَّنف")).toBe(normalizeKey("رقم_الصنف"));
    expect(normalizeKey("Item  Code")).toBe(normalizeKey("item-code"));
    expect(normalizeKey("صنف ١")).toBe(normalizeKey("صنف1"));
  });

  it("يطابق المرادفات العربية والإنجليزية على الحقل الرسمي", () => {
    expect(matchHeader("كود الصنف").field).toBe("sku");
    expect(matchHeader("Item Code").field).toBe("sku");
    expect(matchHeader("اسم المادة").field).toBe("name");
    expect(matchHeader("Selling Price").field).toBe("price");
    expect(matchHeader("الباركود").field).toBe("barcode");
  });

  it("يتحمّل الأخطاء الإملائية البسيطة (مطابقة تقريبية)", () => {
    expect(matchHeader("الباركو").field).toBe("barcode");
    expect(matchHeader("قيمه").score).toBeGreaterThan(0.5);
  });

  it("لا يربط حقلين بنفس العمود ولا عمودين بنفس الحقل", () => {
    const { map } = matchHeaders(["كود الصنف", "رقم الصنف", "اسم الصنف"]);
    const fields = Object.values(map);
    expect(new Set(fields).size).toBe(fields.length);
  });

  it("الربط المتعلَّم يتقدم على أي مطابقة أخرى", () => {
    const learned = { [normalizeKey("العمود الغريب")]: "sku" };
    const m = matchHeader("العمود الغريب", { learned });
    expect(m.field).toBe("sku");
    expect(m.source).toBe("learned");
  });

  it("يحوّل القيم حسب نوع الحقل", () => {
    expect(coerceValue("stock", "1,250")).toBe(1250);
    expect(coerceValue("price", "٣٥٠")).toBe(350);
    expect(coerceValue("name", "  أرز  ")).toBe("أرز");
  });
});

describe("القوالب تعتمد القاموس الموحّد", () => {
  const products = BUILTIN_TEMPLATES.find((t) => t.key === "products.master")!;

  it("يتعرف على ملف بأسماء أعمدة مختلفة تمامًا", () => {
    const { map, missingRequired } = mapHeaders(products, [
      "Item Code",
      "Product Name",
      "الوحده",
      "الكمية المتوفرة",
      "سعر التجزئة",
    ]);
    expect(missingRequired).toEqual([]);
    expect(map["Item Code"]).toBe("sku");
    expect(map["Product Name"]).toBe("name");
    expect(map["سعر التجزئة"]).toBe("price_retail");
  });
});

describe("قارئ الجداول الخام", () => {
  it("يكتشف صف الترويسة ويتجاهل الصفوف الفارغة", () => {
    const { headers, rows } = aoaToTable([
      ["", "", ""],
      ["تقرير الأصناف", "", ""],
      ["رقم الصنف", "اسم الصنف", "الرصيد"],
      ["A-1", "أرز", "10"],
      ["A-2", "سكر", "20"],
    ]);
    expect(headers).toEqual(["رقم الصنف", "اسم الصنف", "الرصيد"]);
    expect(rows).toHaveLength(2);
    expect(rows[1]["اسم الصنف"]).toBe("سكر");
  });

  it("يمنع تكرار أسماء الأعمدة", () => {
    const { headers } = aoaToTable([
      ["الاسم", "الاسم"],
      ["a", "b"],
    ]);
    expect(new Set(headers).size).toBe(2);
  });
});
