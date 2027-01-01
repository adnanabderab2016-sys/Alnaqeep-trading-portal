/**
 * مركز إدارة القوالب — المرحلة السابعة (بنود 4 و 10 و 11)
 * -------------------------------------------------------
 * قالب = تعريف مصدر ERP + الجدول الهدف + خريطة الأعمدة + سياسة الاستيراد.
 * القوالب المدمجة (Built-in) تعكس السلوك القائم حرفيًا (توافق كامل مع Onyx)،
 * والقوالب المخزّنة في `platform_templates` تُدار بإصدارات من مركز البيانات.
 */
import { supabase } from "@/integrations/supabase/client";
import type { DuplicatePolicy, ErpSource } from "@/lib/config/system-config";
import { coerceValue, matchHeaders, normalizeKey, officialLabel } from "./fields";

type Json = string | number | boolean | null | Json[] | { [key: string]: Json | undefined };

export type TemplateStatus = "draft" | "active" | "disabled" | "archived";
export type TemplateKind = "import" | "export";

export interface TemplateColumn {
  /** اسم العمود في النظام */
  field: string;
  /** العناوين المقبولة في الملف (تُطابَق بعد التطبيع) */
  aliases: string[];
  label: string;
  required?: boolean;
  kind?: "text" | "number" | "date";
}

/** القالب الأساسي وقالب الكشف التلقائي كلاهما مسار تحديث أرصدة فقط. */
export function isStockBalanceTemplate(
  template: Pick<TemplateDef, "key" | "targetTable">,
): boolean {
  return (
    template.targetTable === "products" &&
    (template.key === "onyx.stock" || template.key === "onyx.stock.auto")
  );
}

/** Price-only imports update existing product prices and never write catalogue or stock fields. */
export function isPriceOnlyTemplate(template: Pick<TemplateDef, "key" | "targetTable">): boolean {
  return template.targetTable === "products" && template.key.startsWith("products.prices");
}

export interface TemplateDef {
  key: string;
  version: number;
  name: string;
  description?: string;
  erpSource: ErpSource;
  kind: TemplateKind;
  targetTable: string;
  status: TemplateStatus;
  columns: TemplateColumn[];
  duplicatePolicy?: DuplicatePolicy;
  builtIn?: boolean;
  changelog?: string;
  createdAt?: string;
  updatedAt?: string;
  id?: string;
}

/**
 * تطبيع عنوان العمود — يفوَّض إلى قاموس الحقول الموحّد (المصدر الوحيد للحقيقة).
 */
export function normalizeHeader(s: unknown): string {
  return normalizeKey(s);
}

const col = (
  field: string,
  label: string,
  aliases: string[],
  extra: Partial<TemplateColumn> = {},
): TemplateColumn => ({ field, label, aliases, ...extra });

/**
 * القوالب المدمجة — أسماء عامة محايدة غير مرتبطة بأي برنامج محاسبي.
 * القوالب مجرد ملفات مساعدة: الاستيراد ينجح بدونها عبر الكشف التلقائي.
 */
export const BUILTIN_TEMPLATES: TemplateDef[] = [
  {
    key: "products.prices",
    version: 2,
    name: "استيراد أسعار الأصناف الحالية فقط",
    description:
      "يحدّث أسعار الأصناف الموجودة بمطابقة رقم الصنف والوحدة الحالية؛ لا ينشئ أصنافًا ولا يغيّر بيانات الأصناف أو المخزون. عند تكرار رقم الصنف بوحدات مختلفة يُختار الصف المطابق لوحدة الكتالوج فقط.",
    erpSource: "generic",
    kind: "import",
    targetTable: "products",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col(
        "sku",
        "رقم الصنف",
        ["sku", "رقم الصنف", "كود الصنف", "رقم المادة", "item code", "item number", "product code"],
        { required: true },
      ),
      col("unit", "الوحدة", ["unit", "الوحدة", "الوحده", "العبوه", "العبوة", "وحدة رئيسية"]),
      col(
        "price_wholesale_wholesale",
        "السعر الأساسي — السعر المستورد",
        [
          "السعر",
          "سعر البيع",
          "السعر الأساسي",
          "السعر الاساسي",
          "سعر الأساس",
          "base price",
          "basic price",
          "price",
          "selling price",
          "sale price",
          "unit price",
          "sell_price_1",
        ],
        { kind: "number" },
      ),
      col(
        "price_wholesale",
        "سعر الجملة",
        ["سعر الجملة", "سعر الموزع", "wholesale price", "distributor price", "price2"],
        { kind: "number" },
      ),
      col(
        "price_retail",
        "سعر التجزئة",
        ["سعر التجزئة", "سعر المستهلك", "retail price", "consumer price", "price3"],
        { kind: "number" },
      ),
    ],
  },
  {
    key: "products.master",
    version: 2,
    name: "قالب الأصناف والأسعار",
    description: "استيراد الأصناف مع التصنيفات وأسعار الفئات الثلاث.",
    erpSource: "generic",
    kind: "import",
    targetTable: "products",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("sku", "رقم الصنف", ["sku", "رقمالصنف", "كودالصنف", "code"], { required: true }),
      col("name", "اسم الصنف", ["name", "اسمالصنف", "الصنف"], { required: true }),
      col("description", "الوصف", ["description", "الوصف"]),
      col("unit", "الوحدة", ["unit", "الوحده", "العبوه", "العبوة", "وحدة رئيسية"]),
      col(
        "stock",
        "الرصيد",
        [
          "stock",
          "الرصيد",
          "الكميه",
          "quantity",
          "الكميهالمتاحه",
          "كمية المخزون",
          "رصيد المخزون",
          "الرصيد الحالي",
          "الرصيد المتوفر",
          "الكمية المتوفرة",
          "الكمية\nالمتوفرة",
          "الكمية المتاحة",
          "المخزون",
          "المتوفر",
          "المتاح",
        ],
        { kind: "number" },
      ),
      col("barcode", "الباركود", ["barcode", "الباركود", "رقم الباركود"]),
      col("category", "التصنيف", ["category", "التصنيف", "المجموعه"]),
      col(
        "price_wholesale_wholesale",
        "السعر الأساسي",
        [
          "السعر",
          "سعر البيع",
          "السعر الأساسي",
          "السعر الاساسي",
          "سعر الأساس",
          "price",
          "selling price",
          "sale price",
          "unit price",
          "pricewholesalewholesale",
          "price_wholesale_of_wholesale",
          "base_price",
          "جملهالجمله",
        ],
        { kind: "number" },
      ),
      col(
        "price_wholesale",
        "سعر الجملة",
        [
          "سعر الجملة",
          "سعر الموزع",
          "wholesale price",
          "distributor price",
          "pricewholesale",
          "الجمله",
        ],
        { kind: "number" },
      ),
      col(
        "price_retail",
        "سعر التجزئة",
        [
          "سعر التجزئة",
          "سعر المستهلك",
          "retail price",
          "consumer price",
          "priceretail",
          "التجزئه",
          "قطاعي",
        ],
        { kind: "number" },
      ),
    ],
  },
  {
    // إضافة صنف جديد أو تحديث رصيده؛ يمنع الحقول الناقصة التي تُنتج وحدة/رصيدًا افتراضيًا.
    key: "onyx.stock",
    version: 5,
    name: "قالب تحديث أرصدة المخزون والتسعيرات",
    description:
      "تحديث أرصدة أصناف موجودة فقط؛ لا ينشئ أصنافًا جديدة، مع ربط اختياري لأسعار الفئات.",
    erpSource: "generic",
    kind: "import",
    targetTable: "products",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("sku", "رقم الصنف", ["sku", "رقمالصنف", "كودالصنف", "code"], { required: true }),
      col("name", "اسم الصنف", ["name", "اسمالصنف", "الصنف"], { required: true }),
      col("unit", "الوحدة", ["unit", "الوحده", "العبوه", "العبوة", "وحدة رئيسية"], {
        required: true,
      }),
      col(
        "stock",
        "الرصيد",
        [
          "stock",
          "الرصيد",
          "الكميه",
          "quantity",
          "الكميهالمتاحه",
          "رصيدالمخزون",
          "كمية المخزون",
          "رصيد المخزون",
          "الرصيد الحالي",
          "الرصيد المتوفر",
          "الكمية المتوفرة",
          "الكمية المتاحة",
          "المخزون",
          "المتوفر",
          "المتاح",
          "qty",
          "balance",
        ],
        {
          required: true,
          kind: "number",
        },
      ),
      col(
        "price_wholesale_wholesale",
        "السعر — الأساسي",
        ["السعر الأساسي", "سعر الأساس", "جملة الجملة", "base price", "basic price"],
        { kind: "number" },
      ),
      col(
        "price_wholesale",
        "السعر — الجملة",
        ["سعر الجملة", "سعر الموزع", "الجملة", "wholesale price", "distributor price"],
        { kind: "number" },
      ),
      col(
        "price_retail",
        "السعر — التجزئة",
        ["سعر التجزئة", "سعر المستهلك", "قطاعي", "retail price", "consumer price"],
        { kind: "number" },
      ),
    ],
  },
  {
    // لقطة مخزون تفصيلية حسب المستودع (تحليلات الذكاء فقط) — تتطلب عمود المخزن.
    key: "onyx.stock.warehouse",
    version: 1,
    name: "قالب مخزون المستودعات (تحليلي)",
    erpSource: "generic",
    kind: "import",
    targetTable: "ai_stock_snapshot",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("sku", "رقم الصنف", ["sku", "رقمالصنف", "كودالصنف"], { required: true }),
      col("warehouse", "المخزن", ["warehouse", "المخزن"], { required: true }),
      col("quantity", "الكمية", ["quantity", "الكميه", "الرصيد"], {
        kind: "number",
        required: true,
      }),
      col("snapshot_date", "التاريخ", ["snapshotdate", "التاريخ"], { kind: "date" }),
    ],
  },
  {
    key: "onyx.movements",
    version: 1,
    name: "قالب حركة الأصناف",
    erpSource: "generic",
    kind: "import",
    targetTable: "ai_stock_movements_snapshot",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("sku", "رقم الصنف", ["sku", "رقمالصنف"], { required: true }),
      col("movement_date", "تاريخ الحركة", ["movementdate", "التاريخ"], {
        kind: "date",
        required: true,
      }),
      col("movement_type", "نوع الحركة", ["movementtype", "نوعالحركه", "البيان"], {
        required: true,
      }),
      col("qty_in", "وارد", ["qtyin", "وارد"], { kind: "number" }),
      col("qty_out", "منصرف", ["qtyout", "منصرف", "صادر"], { kind: "number" }),
      col("balance", "الرصيد", ["balance", "الرصيد"], { kind: "number" }),
      col("warehouse", "المخزن", ["warehouse", "المخزن"]),
      col("reference", "المرجع", ["reference", "المرجع", "رقمالمستند"]),
    ],
  },
  {
    key: "onyx.receivables",
    version: 1,
    name: "قالب حسابات العملاء",
    erpSource: "generic",
    kind: "import",
    targetTable: "ai_customer_receivables_snapshot",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("customer_code", "كود العميل", ["customercode", "كودالعميل"], { required: true }),
      col("customer_name", "اسم العميل", ["customername", "اسمالعميل"]),
      col("invoice_ref", "رقم الفاتورة", ["invoiceref", "رقمالفاتوره"]),
      col("due_date", "تاريخ الاستحقاق", ["duedate", "الاستحقاق"], { kind: "date" }),
      col("amount", "المبلغ", ["amount", "المبلغ", "الرصيد"], { kind: "number" }),
    ],
  },
  {
    key: "onyx.obligations",
    version: 1,
    name: "قالب حسابات الموردين",
    erpSource: "generic",
    kind: "import",
    targetTable: "ai_supplier_obligations_snapshot",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("supplier_code", "كود المورد", ["suppliercode", "كودالمورد"], { required: true }),
      col("supplier_name", "اسم المورد", ["suppliername", "اسمالمورد"]),
      col("invoice_ref", "رقم الفاتورة", ["invoiceref", "رقمالفاتوره"]),
      col("due_date", "تاريخ الاستحقاق", ["duedate", "الاستحقاق"], { kind: "date" }),
      col("amount", "المبلغ", ["amount", "المبلغ"], { kind: "number" }),
    ],
  },
  {
    key: "onyx.cashiers",
    version: 1,
    name: "قالب الصناديق",
    erpSource: "generic",
    kind: "import",
    targetTable: "ai_cashiers_snapshot",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("cashier_code", "كود الصندوق", ["cashiercode", "كودالصندوق"], { required: true }),
      col("cashier_name", "اسم الصندوق", ["cashiername", "اسمالصندوق"]),
      col("movement_date", "التاريخ", ["movementdate", "التاريخ"], { kind: "date" }),
      col("sent", "مرسل", ["sent", "مرسل"], { kind: "number" }),
      col("received", "مستلم", ["received", "مستلم"], { kind: "number" }),
      col("pending", "معلق", ["pending", "معلق"], { kind: "number" }),
      col("balance", "الرصيد", ["balance", "الرصيد"], { kind: "number" }),
      col("reference", "المرجع", ["reference", "المرجع"]),
    ],
  },
  {
    // بيانات العملاء تُحدَّث مباشرة على جدول العملاء — بالرقم التجاري لا المعرّف الداخلي.
    key: "customers.master",
    version: 1,
    name: "قالب بيانات العملاء",
    description: "استيراد/تصدير بيانات العملاء بالرقم التجاري (رقم العميل) دون أي معرّف داخلي.",
    erpSource: "generic",
    kind: "import",
    targetTable: "profiles",
    status: "active",
    builtIn: true,
    duplicatePolicy: "update",
    columns: [
      col("customer_code", "رقم العميل", ["customercode", "رقمالعميل", "كودالعميل"], {
        required: true,
      }),
      col("full_name", "اسم العميل", ["customername", "اسمالعميل", "name"], {
        required: true,
      }),
      col("account_no", "رقم الحساب", ["accountno", "رقمالحساب"]),
      col("customer_group", "المجموعة", ["group", "المجموعه"]),
      col("city", "المدينة", ["city", "المدينه"]),
      col("phone", "رقم التلفون", ["phone", "رقمالتلفون", "الجوال", "التلفون"]),
      col("suspended", "توقيف", ["suspended", "توقيف", "موقوف"]),
      col("last_deal_date", "تاريخ التعامل", ["lastdealdate", "تاريخالتعامل"], { kind: "date" }),
    ],
  },
];

/**
 * Every import template that writes to products must expose the three explicit
 * customer price tiers. Older/custom stock templates may predate these fields;
 * extending them here keeps the MappingReview dropdown consistent.
 *
 * A generic source column named "السعر" defaults to the base tier. Only
 * explicit wholesale/retail source columns map to those customer tiers.
 */
export function withProductPriceTierColumns(template: TemplateDef): TemplateDef {
  if (template.targetTable !== "products") return template;

  const additions: TemplateColumn[] = [
    {
      field: "price_wholesale_wholesale",
      label: "السعر الأساسي",
      aliases: [
        "السعر الأساسي",
        "سعر الأساس",
        "جملة الجملة",
        "base price",
        "basic price",
        "price_wholesale_of_wholesale",
        "base_price",
        // Generic price columns always enter as the base price. Customer-tier
        // differences are created only through the Pricing Engine rules.
        "السعر",
        "سعر البيع",
        "سعر الوحدة",
        "سعر الصنف",
        "price",
        "unit price",
        "selling price",
        "sale price",
        "sell price",
      ],
      kind: "number",
    },
    {
      field: "price_wholesale",
      label: "سعر الجملة",
      aliases: ["سعر الجملة", "سعر الموزع", "الجملة", "wholesale price", "distributor price"],
      kind: "number",
    },
    {
      field: "price_retail",
      label: "سعر التجزئة",
      aliases: ["سعر التجزئة", "سعر المستهلك", "قطاعي", "retail price", "consumer price"],
      kind: "number",
    },
  ];

  const byField = new Map(template.columns.map((column) => [column.field, column]));
  const columns = template.columns.map((column) => {
    if (column.field !== "price_wholesale_wholesale") return column;
    const base = additions[0]!;
    const aliases = [...new Set([...(column.aliases ?? []), ...base.aliases])];
    return { ...column, aliases, kind: column.kind ?? ("number" as const) };
  });

  for (const addition of additions) {
    if (!byField.has(addition.field)) {
      columns.push({ ...addition, aliases: [...addition.aliases] });
    }
  }

  return { ...template, columns };
}

export const TEMPLATE_STATUS_LABELS: Record<TemplateStatus, string> = {
  draft: "مسودة",
  active: "مفعّل",
  disabled: "معطّل",
  archived: "مؤرشف",
};

const GENERIC_BASE_PRICE_HEADERS = new Set(
  [
    "السعر",
    "سعر البيع",
    "السعر النهائي",
    "سعر الوحدة",
    "سعر الصنف",
    "price",
    "unit price",
    "selling price",
    "sale price",
    "sell price",
  ].map(normalizeKey),
);

/**
 * A generic price is the one canonical base value. A remembered mapping from
 * an earlier workflow must not silently send it to wholesale or retail.
 * Explicitly named tier columns remain independently mappable.
 */
export function mapGenericPriceHeadersToBase(
  headers: readonly string[],
  sourceMap: Readonly<Record<string, string>>,
): Record<string, string> {
  const next = { ...sourceMap };
  const genericHeaders = headers.filter((header) =>
    GENERIC_BASE_PRICE_HEADERS.has(normalizeKey(header)),
  );
  if (!genericHeaders.length) return next;

  const explicitBaseHeader = Object.entries(next).find(
    ([header, field]) =>
      field === "price_wholesale_wholesale" &&
      !GENERIC_BASE_PRICE_HEADERS.has(normalizeKey(header)),
  )?.[0];

  const selectedGeneric = genericHeaders[0];
  if (!selectedGeneric || explicitBaseHeader) {
    for (const header of genericHeaders) {
      if (next[header] !== "price_wholesale_wholesale") delete next[header];
    }
    return next;
  }

  for (const [header, field] of Object.entries(next)) {
    if (field === "price_wholesale_wholesale" && header !== selectedGeneric) delete next[header];
  }
  next[selectedGeneric] = "price_wholesale_wholesale";
  return next;
}

/** مطابقة عناوين الملف على أعمدة القالب. */
export function mapHeaders(
  template: TemplateDef,
  headers: readonly string[],
  learned?: Readonly<Record<string, string>>,
): { map: Record<string, string>; unmatched: string[]; missingRequired: string[] } {
  const allowed = template.columns.map((c) => c.field);
  const extraAliases: Record<string, string[]> = {};
  for (const c of template.columns) extraAliases[c.field] = [c.label, ...(c.aliases ?? [])];

  const matched = matchHeaders(headers, { allowed, extraAliases, learned });
  const map = mapGenericPriceHeadersToBase(headers, matched.map);
  const unmatched = headers.filter((header) => !map[header]);
  const used = new Set(Object.values(map));
  const missingRequired = template.columns
    .filter((c) => c.required && !used.has(c.field))
    .map((c) => c.field);
  return { map, unmatched, missingRequired };
}

/** تحويل صف من عناوين الملف إلى حقول النظام. */
export function applyTemplate(
  template: TemplateDef,
  row: Record<string, unknown>,
  map: Record<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [h, field] of Object.entries(map)) {
    const def = template.columns.find((c) => c.field === field);
    const v = row[h];
    if (def?.kind === "number" && v !== "" && v != null) {
      const n = coerceValue(field, v);
      out[field] = typeof n === "number" && Number.isFinite(n) ? n : null;
      continue;
    }
    const coerced = def?.kind ? v : coerceValue(field, v);
    out[field] = typeof coerced === "string" ? coerced.trim() : coerced;
  }
  return out;
}

/** الاسم الرسمي الوحيد لأي حقل داخل قالب (يعتمد القاموس الموحّد أولًا). */
export function columnLabel(template: TemplateDef, field: string): string {
  return officialLabel(field) || template.columns.find((c) => c.field === field)?.label || field;
}

/** قواعد دلالية تمنع توجيه ملف الأصناف إلى قالب رصيد/حركة/مستودع بالخطأ. */
function hasAnyHeader(headers: readonly string[], aliases: readonly string[]): boolean {
  const accepted = new Set(aliases.map(normalizeHeader));
  return headers.some((header) => accepted.has(normalizeHeader(header)));
}
const STOCK_BALANCE_HEADERS = [
  "الرصيد",
  "الكمية",
  "الكميه",
  "كمية المخزون",
  "رصيد المخزون",
  "الرصيد الحالي",
  "الرصيد المتوفر",
  "الكمية المتوفرة",
  "الكمية المتاحة",
  "المخزون",
  "المتوفر",
  "المتاح",
  "quantity",
  "qty",
  "stock",
  "balance",
];
const MOVEMENT_DATE_HEADERS = ["تاريخ الحركة", "تاريخالحركة", "movement date", "movementdate"];
const MOVEMENT_TYPE_HEADERS = [
  "نوع الحركة",
  "نوعالحركة",
  "نوعالحركه",
  "movement type",
  "movementtype",
];
const WAREHOUSE_HEADERS = ["المخزن", "المستودع", "warehouse", "storehouse"];

function isSemanticallyCompatibleImportTemplate(
  template: TemplateDef,
  headers: readonly string[],
  learned?: Readonly<Record<string, string>>,
): boolean {
  if (isPriceOnlyTemplate(template)) {
    if (hasAnyHeader(headers, STOCK_BALANCE_HEADERS)) return false;
    const mappedFields = Object.values(mapHeaders(template, headers, learned).map);
    return mappedFields.includes("sku") && mappedFields.some((field) => field.startsWith("price_"));
  }
  if (template.key === "onyx.stock") {
    const mapping = mapHeaders(template, headers, learned).map;
    return hasAnyHeader(headers, STOCK_BALANCE_HEADERS) && Object.values(mapping).includes("stock");
  }
  if (template.key === "onyx.movements") {
    return (
      hasAnyHeader(headers, MOVEMENT_DATE_HEADERS) && hasAnyHeader(headers, MOVEMENT_TYPE_HEADERS)
    );
  }
  if (template.key === "onyx.stock.warehouse") {
    return hasAnyHeader(headers, WAREHOUSE_HEADERS);
  }
  return true;
}

const COMPOSITE_PRODUCT_REQUIRED_FIELDS = ["sku", "name", "unit", "stock"] as const;

/**
 * A mixed catalog/stock workbook must use the catalog import path so category
 * inference and the post-write price verification/publish guards remain active.
 * Stock-only workbooks keep the stricter existing-products-only template.
 */
function detectCompositeProductTemplate(
  templates: readonly TemplateDef[],
  headers: readonly string[],
  learned?: Readonly<Record<string, string>>,
): { template: TemplateDef; score: number } | null {
  const template = templates.find(
    (candidate) =>
      candidate.key === "products.master" &&
      candidate.status === "active" &&
      candidate.kind === "import",
  );
  if (!template) return null;

  const { map, missingRequired } = mapHeaders(template, headers, learned);
  const fields = new Set(Object.values(map));
  const hasSalePrice = Array.from(fields).some((field) => field.startsWith("price_"));
  if (
    missingRequired.length > 0 ||
    !COMPOSITE_PRODUCT_REQUIRED_FIELDS.every((field) => fields.has(field)) ||
    !hasSalePrice
  ) {
    return null;
  }

  return {
    template,
    score: Object.keys(map).length / Math.max(template.columns.length, 1),
  };
}

/** اختيار أفضل قالب مطابق لعناوين الملف. */
export function detectTemplate(
  templates: readonly TemplateDef[],
  headers: readonly string[],
  learned?: Readonly<Record<string, string>>,
): { template: TemplateDef; score: number } | null {
  const compositeProductTemplate = detectCompositeProductTemplate(templates, headers, learned);
  if (compositeProductTemplate) return compositeProductTemplate;

  const stockTemplate = templates.find(
    (template) =>
      template.key === "onyx.stock" && template.status === "active" && template.kind === "import",
  );
  if (stockTemplate && isSemanticallyCompatibleImportTemplate(stockTemplate, headers, learned)) {
    const stockMapping = mapHeaders(stockTemplate, headers, learned);
    const mappedFields = new Set(Object.values(stockMapping.map));
    if (
      mappedFields.has("sku") &&
      mappedFields.has("stock") &&
      stockMapping.missingRequired.length === 0
    ) {
      return {
        template: stockTemplate,
        score: Object.keys(stockMapping.map).length / Math.max(stockTemplate.columns.length, 1),
      };
    }
  }

  // A price-only workbook takes the safer existing-products-only path.
  const pricesTemplate = templates.find(
    (template) =>
      template.key === "products.prices" &&
      template.status === "active" &&
      template.kind === "import",
  );
  if (pricesTemplate && isSemanticallyCompatibleImportTemplate(pricesTemplate, headers, learned)) {
    return {
      template: pricesTemplate,
      score:
        Object.keys(mapHeaders(pricesTemplate, headers, learned).map).length /
        Math.max(pricesTemplate.columns.length, 1),
    };
  }

  let best: { template: TemplateDef; score: number } | null = null;
  for (const t of templates) {
    if (t.status !== "active" || t.kind !== "import") continue;
    if (!isSemanticallyCompatibleImportTemplate(t, headers, learned)) continue;
    const { map, missingRequired } = mapHeaders(t, headers, learned);
    if (missingRequired.length) continue;
    const score = Object.keys(map).length / Math.max(t.columns.length, 1);
    if (!best || score > best.score) best = { template: t, score };
  }
  return best;
}

/**
 * قالب تلقائي عند عدم مطابقة أي قالب: يُبنى من الأعمدة المطابقة في القاموس
 * الموحّد. القوالب مجرد ملفات مساعدة — الاستيراد ينجح بدونها.
 */
export function buildAutoTemplate(
  templates: readonly TemplateDef[],
  headers: readonly string[],
  learned?: Readonly<Record<string, string>>,
): TemplateDef | null {
  const compositeProductTemplate = detectCompositeProductTemplate(templates, headers, learned);
  if (compositeProductTemplate) {
    const template = compositeProductTemplate.template;
    const { map } = mapHeaders(template, headers, learned);
    const used = new Set(Object.values(map));
    const requiredFields = new Set<string>(COMPOSITE_PRODUCT_REQUIRED_FIELDS);
    return {
      ...template,
      key: "products.master.auto",
      name: "كشف تلقائي — الأصناف والمخزون والأسعار",
      builtIn: false,
      columns: template.columns.map((column) => ({
        ...column,
        required: requiredFields.has(column.field) || (!!column.required && used.has(column.field)),
      })),
    };
  }

  const stockTemplate = templates.find(
    (template) =>
      template.key === "onyx.stock" && template.status !== "archived" && template.kind === "import",
  );
  if (stockTemplate && isSemanticallyCompatibleImportTemplate(stockTemplate, headers, learned)) {
    const stockMapping = mapHeaders(stockTemplate, headers, learned).map;
    const mappedFields = new Set(Object.values(stockMapping));
    if (mappedFields.has("sku") && mappedFields.has("stock")) {
      const used = new Set(Object.values(stockMapping));
      return {
        ...stockTemplate,
        key: `${stockTemplate.key}.auto`,
        name: `كشف تلقائي حسب الأعمدة — ${stockTemplate.name}`,
        builtIn: false,
        columns: stockTemplate.columns.map((column) => ({
          ...column,
          required: !!column.required && used.has(column.field),
        })),
      };
    }
  }

  const pricesTemplate = templates.find(
    (template) =>
      template.key === "products.prices" &&
      template.status !== "archived" &&
      template.kind === "import",
  );
  if (pricesTemplate && isSemanticallyCompatibleImportTemplate(pricesTemplate, headers, learned)) {
    const { map } = mapHeaders(pricesTemplate, headers, learned);
    const used = new Set(Object.values(map));
    return {
      ...pricesTemplate,
      key: "products.prices.auto",
      name: "كشف تلقائي — استيراد أسعار الأصناف الحالية فقط",
      builtIn: false,
      columns: pricesTemplate.columns.map((column) => ({
        ...column,
        required: !!column.required && used.has(column.field),
      })),
    };
  }

  let best: { template: TemplateDef; matched: number } | null = null;
  for (const t of templates) {
    if (t.kind !== "import" || t.status === "archived") continue;
    if (!isSemanticallyCompatibleImportTemplate(t, headers, learned)) continue;
    const { map } = mapHeaders(t, headers, learned);
    const matched = new Set(Object.values(map)).size;
    if (matched === 0) continue;
    if (!best || matched > best.matched) best = { template: t, matched };
  }
  if (!best) return null;
  const t = best.template;
  const { map } = mapHeaders(t, headers, learned);
  const used = new Set(Object.values(map));
  const keyCols = new Set(t.columns.filter((c) => c.required).map((c) => c.field));
  // نُبقي الحقول المفتاحية إلزامية فقط إن كانت مطابَقة فعلًا
  return {
    ...t,
    key: `${t.key}.auto`,
    name: `كشف تلقائي حسب الأعمدة — ${t.name}`,
    builtIn: false,
    columns: t.columns.map((c) => ({
      ...c,
      required: !!c.required && (used.has(c.field) || keyCols.has(c.field)),
    })),
  };
}

// ---------------------------------------------------------------------------
// مستودع القوالب المخزّنة (إصدارات)
// ---------------------------------------------------------------------------

type TemplateDbRow = {
  id?: string | null;
  template_key: string;
  version: number;
  name: string;
  description?: string | null;
  erp_source?: string | null;
  kind?: string | null;
  target_table: string;
  status?: string | null;
  columns?: unknown;
  options?: unknown;
  changelog?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const fromRow = (r: TemplateDbRow): TemplateDef => ({
  id: r.id ?? undefined,
  key: r.template_key,
  version: r.version,
  name: r.name,
  description: r.description ?? undefined,
  erpSource: (r.erp_source ?? "generic") as ErpSource,
  kind: (r.kind ?? "import") as TemplateKind,
  targetTable: r.target_table,
  status: (r.status ?? "draft") as TemplateStatus,
  columns: Array.isArray(r.columns) ? (r.columns as unknown as TemplateColumn[]) : [],
  duplicatePolicy: (asRecord(r.options).duplicatePolicy ?? undefined) as
    | DuplicatePolicy
    | undefined,
  changelog: r.changelog ?? undefined,
  createdAt: r.created_at ?? undefined,
  updatedAt: r.updated_at ?? undefined,
});

export const templatesRepo = {
  async list(): Promise<TemplateDef[]> {
    const { data, error } = await supabase
      .from("platform_templates")
      .select("*")
      .order("template_key")
      .order("version", { ascending: false });
    if (error) throw error;
    return (data ?? []).map(fromRow);
  },

  /** كل القوالب المتاحة للاستخدام: المدمجة + المخزّنة (أحدث إصدار مفعّل). */
  async effective(): Promise<TemplateDef[]> {
    let stored: TemplateDef[] = [];
    try {
      stored = await templatesRepo.list();
    } catch {
      stored = [];
    }
    const latest = new Map<string, TemplateDef>();
    for (const t of stored) {
      const cur = latest.get(t.key);
      if (!cur || t.version > cur.version) latest.set(t.key, t);
    }
    const out = [...BUILTIN_TEMPLATES];
    for (const t of latest.values()) {
      const i = out.findIndex((b) => b.key === t.key);
      if (i >= 0) {
        // A stale stored copy must not hide a newer built-in template version.
        if (t.version >= out[i]!.version) out[i] = t;
      } else out.push(t);
    }
    return out;
  },

  async createVersion(
    t: Omit<TemplateDef, "version"> & { version?: number },
    userId?: string | null,
  ) {
    const { data: existing } = await supabase
      .from("platform_templates")
      .select("version")
      .eq("template_key", t.key)
      .order("version", { ascending: false })
      .limit(1);
    const nextVersion = ((existing?.[0]?.version as number) ?? baseVersion(t.key)) + 1;
    const { error } = await supabase.from("platform_templates").insert({
      template_key: t.key,
      version: t.version ?? nextVersion,
      name: t.name,
      description: t.description ?? null,
      erp_source: t.erpSource,
      kind: t.kind,
      target_table: t.targetTable,
      status: t.status ?? "draft",
      columns: t.columns as unknown as Json,
      options: { duplicatePolicy: t.duplicatePolicy ?? null } as unknown as Json,
      changelog: t.changelog ?? null,
      created_by: userId ?? null,
    });
    if (error) throw error;
  },

  async setStatus(id: string, status: TemplateStatus) {
    const { error } = await supabase.from("platform_templates").update({ status }).eq("id", id);
    if (error) throw error;
  },

  async remove(id: string) {
    const { error } = await supabase.from("platform_templates").delete().eq("id", id);
    if (error) throw error;
  },
};

function baseVersion(key: string): number {
  return BUILTIN_TEMPLATES.find((b) => b.key === key)?.version ?? 0;
}
