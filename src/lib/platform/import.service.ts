/**
 * خدمة الاستيراد الموحّدة (Unified Import Service) — المرحلة السابعة (بنود 2،3،5،8)
 * ---------------------------------------------------------------------------------
 * المسار الوحيد المسموح لأي عملية استيراد في النظام:
 *
 *   قراءة الملف → سياسة الأمن → كشف/اختيار القالب → المنطقة المؤقتة (Sandbox)
 *   → تقرير الجودة → التطبيق عبر محرك الاستيراد (Chunk + Retry + Resume)
 *   → سجل تدقيق كامل في `import_jobs` / `import_job_rows`.
 *
 * يُمنع منعًا باتًا وجود منطق استيراد داخل الصفحات: الصفحات تستدعي
 * `parseImportFile` ثم `validateImport` ثم `applyImport` فقط.
 */
import { readAnyFile, type ReaderKind } from "./readers";
import { loadLearnedMappings } from "./mapping-memory";
import { loadCustomSynonyms, matchHeaders, officialLabel, type HeaderMatch } from "./fields";
import { supabase } from "@/integrations/supabase/client";
import {
  IMPORT_KEYS,
  runImportJob,
  type ImportJobResult,
  type ImportProgress,
  type ImportControl,
} from "@/lib/import-upsert";
import { looseMatchKey, normalizeMatchKey } from "./match-key";
import {
  assertWriteAllowed,
  canonicalizeRows,
  enforceTemporalIntegrity,
  pinProfile,
  SsotViolationError,
} from "./ssot";
import { logAudit } from "@/lib/audit";
import { importCustomers } from "@/lib/import-customers.functions";
import {
  DEFAULT_SYSTEM_CONFIG,
  duplicatePolicyFor,
  type DuplicatePolicy,
  type SystemConfig,
} from "@/lib/config/system-config";
import { checkRateLimit, inspectFile, type SecurityIssue } from "./security";
import { sha256File } from "./resumable-upload";
import {
  evaluateImportGate,
  type DuplicateAction,
  type ImportGateResult,
} from "./import-gate.functions";
import {
  findConflictingProductUnits,
  formatProductUnitConflictMessage,
  stageUnsafeNewProducts,
  validateExistingStockImport,
} from "./product-import-safety";
import {
  categoryIdentityKey,
  validateProductCategoryPlan,
  type ProductCategoryPlan,
} from "./product-category-inference";
import { selectStockRowsForCatalogUnit } from "./onyx-stock-quantity";
import {
  assertImportJobFullyWritten,
  applyImportedProductPriceBatch,
  hasExplicitSalePrice,
  hasOnlyZeroSalePrice,
  buildProductPriceInputs,
  buildProductPriceImportPlan,
  createProductPriceImportBatchId,
  resolveProductPriceInputs,
  verifyProductPricesPersisted,
  selectPriceRowsForCatalogUnit,
  partitionProductPriceChanges,
} from "./product-prices";

// توسعة القاموس المحفوظة محليًا تُحمَّل قبل أي مطابقة أعمدة.
loadCustomSynonyms();
import { canProceedWithImport, runSandbox, type SandboxResult } from "./sandbox";
import {
  applyTemplate,
  buildAutoTemplate,
  detectTemplate,
  isPriceOnlyTemplate,
  isStockBalanceTemplate,
  mapGenericPriceHeadersToBase,
  templatesRepo,
  withProductPriceTierColumns,
  type TemplateDef,
} from "./templates";

const PRIVATE_IMPORT_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  gate_failed: "تعذر التحقق من بوابة الاستيراد قبل البدء. لم تبدأ كتابة البيانات؛ راجع مرجع الدعم.",
  category_update_failed: "تعذر تحديث أحد التصنيفات؛ راجع سجل الأخطاء قبل إعادة المحاولة.",
  product_price_lookup_incomplete:
    "تعذر التحقق من اكتمال أسعار البيع؛ ستبقى الأصناف غير المكتملة مخفية.",
  no_rows_written: "لم تُحفظ صفوف الأصناف المطلوبة؛ راجع تقرير الأخطاء قبل إعادة المحاولة.",
  product_price_apply_failed:
    "تعذر اعتماد أسعار البيع بشكل آمن. لم يُعلن نجاح الاستيراد؛ راجع مرجع الدعم وسجل الأسعار.",
};

export class ImportPlatformError extends Error {
  readonly code: string;
  readonly issues: SecurityIssue[];
  /** نص عربي آمن للعرض؛ التفاصيل التقنية تبقى في technical داخل سجل الدعم. */
  readonly userMessage: string;
  constructor(code: string, message: string, issues: SecurityIssue[] = []) {
    super(message);
    this.name = "ImportPlatformError";
    this.code = code;
    this.issues = issues;
    this.userMessage = PRIVATE_IMPORT_ERROR_MESSAGES[code] ?? message;
  }
}

export interface ParsedFile {
  fileName: string;
  size: number;
  sheet: string;
  sheets: string[];
  headers: string[];
  rows: Record<string, unknown>[];
  /** محرك القراءة المستخدم (Excel / CSV / JSON / PDF / OCR) */
  kind: ReaderKind;
  /** ملاحظات القراءة (مثل استخدام التعرّف الضوئي) */
  notes: string[];
  /** بصمة الملف SHA-256 — مفتاح كشف التكرار */
  hash: string | null;
}

/**
 * القراءة الشاملة لأي ملف وارد (Excel · CSV · JSON · PDF · صور بالتعرّف الضوئي)
 * إلى صفوف خام — بدون أي كتابة أو تحقق منطقي.
 */
export async function parseImportFile(
  file: File,
  cfg: SystemConfig = DEFAULT_SYSTEM_CONFIG,
  sheetName?: string,
  opts: { onOcrProgress?: (p: number) => void } = {},
): Promise<ParsedFile> {
  const verdict = inspectFile(file, cfg.import.security);
  if (!verdict.ok) {
    throw new ImportPlatformError("security_rejected", verdict.issues[0].message, verdict.issues);
  }
  const rate = checkRateLimit(cfg.import.security);
  if (rate) throw new ImportPlatformError("rate_limited", rate.message, [rate]);

  const hash = await sha256File(file).catch(() => null);
  const table = await readAnyFile(file, { sheet: sheetName, onOcrProgress: opts.onOcrProgress });
  if (!table.headers.length) {
    throw new ImportPlatformError(
      "empty_file",
      table.notes[0] ?? "تعذّر استخراج أي جدول من هذا الملف.",
    );
  }

  return {
    fileName: verdict.safeName,
    size: file.size,
    sheet: table.sheet,
    sheets: table.sheets,
    headers: table.headers,
    rows: table.rows,
    kind: table.kind,
    notes: table.notes,
    hash,
  };
}

/** الربط المتعلَّم لجدول هدف (يُستخدم قبل التحقق). */
export async function learnedFor(targetTable: string): Promise<Record<string, string>> {
  return loadLearnedMappings(targetTable);
}

export interface MappingPlan {
  template: TemplateDef;
  matches: HeaderMatch[];
  map: Record<string, string>;
  unmatched: string[];
  missingRequired: string[];
  /** الحقول الرسمية المتاحة لهذا القالب مع أسمائها المعتمدة */
  fields: { field: string; label: string; required: boolean }[];
}

/**
 * بناء خطة الربط لعرضها في «شاشة مراجعة الربط» قبل أي استيراد:
 * كل عمود في الملف ← الحقل الرسمي المقترح ← درجة الثقة ← بدائل.
 */
export function buildMappingPlan(
  template: TemplateDef,
  headers: readonly string[],
  learned?: Readonly<Record<string, string>>,
): MappingPlan {
  const mappingTemplate = withProductPriceTierColumns(template);
  const allowed = mappingTemplate.columns.map((c) => c.field);
  const extraAliases: Record<string, string[]> = {};
  for (const c of mappingTemplate.columns) extraAliases[c.field] = [c.label, ...(c.aliases ?? [])];
  const matched = matchHeaders(headers, { allowed, extraAliases, learned });
  const map = mapGenericPriceHeadersToBase(headers, matched.map);
  const unmatched = headers.filter((header) => !map[header]);
  const used = new Set(Object.values(map));
  const matches = matched.matches.map((match) => {
    const mappedField = map[match.header];
    return mappedField && mappedField !== match.field
      ? { ...match, field: mappedField, source: "alias" as const, score: 1 }
      : match;
  });
  const priceFieldOrder = ["price_wholesale_wholesale", "price_wholesale", "price_retail"];
  const visibleColumns = [...mappingTemplate.columns].sort((a, b) => {
    const ai = priceFieldOrder.indexOf(a.field);
    const bi = priceFieldOrder.indexOf(b.field);
    if (ai < 0 && bi < 0) return 0;
    if (ai < 0) return 1;
    if (bi < 0) return -1;
    return ai - bi;
  });
  return {
    template: mappingTemplate,
    matches,
    map,
    unmatched,
    missingRequired: mappingTemplate.columns
      .filter((c) => c.required && !used.has(c.field))
      .map((c) => c.field),
    fields: visibleColumns.map((c) => ({
      field: c.field,
      label:
        c.field === "price_wholesale_wholesale"
          ? "السعر الأساسي — السعر المستورد"
          : c.label || officialLabel(c.field) || c.field,
      required: !!c.required,
    })),
  };
}

/**
 * Prefer the existing-product price-only workflow for mixed-unit price files.
 * The normal catalog import must continue to reject such files because it
 * would otherwise collapse distinct sale units into one product row.
 */
export function preferPriceOnlyTemplateForMultiUnitFile(
  parsed: ParsedFile,
  templates: readonly TemplateDef[],
  learned?: Readonly<Record<string, string>>,
): TemplateDef | null {
  const candidate = templates.find(
    (template) =>
      template.key === "products.prices" &&
      template.status === "active" &&
      template.kind === "import",
  );
  if (!candidate) return null;

  const plan = buildMappingPlan(candidate, parsed.headers, learned);
  const mappedFields = new Set(Object.values(plan.map));
  const hasSalePrice = [...mappedFields].some((field) => field.startsWith("price_"));
  if (!mappedFields.has("sku") || !mappedFields.has("unit") || !hasSalePrice) return null;

  const sourceRows = parsed.rows.map((row) => applyTemplate(candidate, row, plan.map));
  return findConflictingProductUnits(sourceRows).length > 0 ? candidate : null;
}

/** Prefer the existing-product stock workflow for files with multiple sale units per SKU. */
export function preferStockBalanceTemplateForMultiUnitFile(
  parsed: ParsedFile,
  templates: readonly TemplateDef[],
  learned?: Readonly<Record<string, string>>,
): TemplateDef | null {
  const candidate = templates.find(
    (template) =>
      template.key === "onyx.stock" &&
      template.status === "active" &&
      template.kind === "import",
  );
  if (!candidate) return null;

  const plan = buildMappingPlan(candidate, parsed.headers, learned);
  const mappedFields = new Set(Object.values(plan.map));
  if (!mappedFields.has("sku") || !mappedFields.has("unit") || !mappedFields.has("stock")) {
    return null;
  }

  const sourceRows = parsed.rows.map((row) => applyTemplate(candidate, row, plan.map));
  return findConflictingProductUnits(sourceRows).length > 0 ? candidate : null;
}

/** قائمة القوالب الفعّالة (مدمجة + مخزّنة). */
export async function loadTemplates(): Promise<TemplateDef[]> {
  return templatesRepo.effective();
}

export interface ValidateOptions {
  parsed: ParsedFile;
  templates: readonly TemplateDef[];
  config: SystemConfig;
  templateKey?: string;
  policyOverride?: DuplicatePolicy;
  /** ربط معتمد من شاشة المراجعة */
  mapping?: Readonly<Record<string, string>>;
  learned?: Readonly<Record<string, string>>;
}

/** التحقق الكامل في المنطقة المؤقتة — لا كتابة على الإطلاق. */
export function validateImport(opts: ValidateOptions): SandboxResult {
  const { parsed, templates, config, templateKey, policyOverride } = opts;
  const preferredStockTemplate = templateKey
    ? null
    : preferStockBalanceTemplateForMultiUnitFile(parsed, templates, opts.learned);
  const preferredPriceTemplate =
    templateKey || preferredStockTemplate
      ? null
      : preferPriceOnlyTemplateForMultiUnitFile(parsed, templates, opts.learned);
  const chosen = templateKey
    ? templates.find((t) => t.key === templateKey)
    : (preferredStockTemplate ??
      preferredPriceTemplate ??
      detectTemplate(templates, parsed.headers, opts.learned)?.template ??
      // القوالب اختيارية: عند عدم وجود مطابقة يُبنى قالب تلقائي من الأعمدة.
      buildAutoTemplate(templates, parsed.headers, opts.learned) ??
      undefined);
  if (!chosen) {
    throw new ImportPlatformError(
      "template_not_found",
      "تعذّر التعرف على أي حقل معروف داخل أعمدة الملف — راجع شاشة ربط الأعمدة واربط الأعمدة يدويًا.",
    );
  }
  // Keep the visible mapping options and the sandbox's allowed fields identical,
  // including all three price tiers for legacy/custom product stock templates.
  const effectiveTemplate = withProductPriceTierColumns(chosen);
  const policy =
    policyOverride ??
    effectiveTemplate.duplicatePolicy ??
    duplicatePolicyFor(config, effectiveTemplate.targetTable);

  const sandbox = runSandbox({
    template: effectiveTemplate,
    headers: parsed.headers,
    rawRows: parsed.rows,
    policy,
    security: config.import.security,
    qualityMinScore: config.import.qualityMinScore,
    maxRows: config.import.largeFile.maxRows,
    mapping: opts.mapping,
    learned: opts.learned,
  });

  // Inspect the original workbook rows before the sandbox's SKU duplicate
  // policy collapses records with different package units into one product.
  if (
    effectiveTemplate.targetTable === "products" &&
    !isPriceOnlyTemplate(effectiveTemplate) &&
    !isStockBalanceTemplate(effectiveTemplate) &&
    Object.values(sandbox.headerMap).includes("unit")
  ) {
    const sourceRows = parsed.rows.map((row) =>
      applyTemplate(effectiveTemplate, row, sandbox.headerMap),
    );
    const conflicts = findConflictingProductUnits(sourceRows);
    if (conflicts.length) {
      sandbox.blockers.push(formatProductUnitConflictMessage(conflicts));
      sandbox.canApply = false;
      sandbox.canApplyWithHumanApproval = false;
    }
  }

  return sandbox;
}

export interface ApplyOptions {
  sandbox: SandboxResult;
  parsed: ParsedFile;
  config: SystemConfig;
  file?: File | null;
  userId?: string | null;
  source?: string;
  notes?: string;
  dryRun?: boolean;
  /** إجراء التكرار عند اكتشاف نفس الملف: تجاهل / استبدال / دمج / نسخة جديدة */
  duplicateAction?: DuplicateAction;
  /** اعتماد بشري صريح لحالة إيقاف DQS (50–74) */
  humanApproved?: boolean;
  signal?: AbortSignal;
  /** مقبض الإيقاف المؤقت/الاستئناف (يُفحص عند حدود الشرائح). */
  control?: ImportControl;
  /** إعادة محاولة الشرائح الفاشلة فقط. */
  retryOffsets?: number[];
  onProgress?: (p: ImportProgress) => void;
  /** Reviewed SKU-prefix category plan; persisted only after explicit approval. */
  productCategoryPlan?: ProductCategoryPlan;
}

export interface ApplyResult {
  jobId: string | null;
  inserted: number;
  updated: number;
  failed: number;
  read: number;
  durationMs: number;
  status: string;
  qualityScore: number;
  /** شرائح فشلت ويمكن إعادة محاولتها وحدها. */
  failedChunkOffsets?: number[];
  /** قرار البوابة الخادمية (DQS + التكرار) */
  gate?: ImportGateResult;
  /** تم تخطي الاستيراد لأن الملف مكرر والإجراء «تجاهل» */
  skipped?: boolean;
  /** أصناف جديدة حُفظت كمسودات مخفية لنقص بيانات المخزون أو أسعار الفئات. */
  stagedProducts?: number;
  /** أصناف احتوت على رصيد مخزون صريح في الملف. */
  stockKnownProducts?: number;
  /** Exact-unit stock rows planned by the import; alternate package rows never summed. */
  stockRowsPlanned?: number;
  stockUnitRowsSkipped?: number;
  stockFractionalRows?: number;
  stockOrderableProducts?: number;
  stockBelowOneUnitProducts?: number;
  /** أصناف جديدة نُشرت بعد التحقق من أسعار الفئات الثلاث المخزنة فعلياً. */
  publishedProducts?: number;
  pricingRowsWritten?: number;
  /** Number of validated price rows in a dry run; no writes were performed. */
  pricingRowsPlanned?: number;
  /** Prices already stored at the requested value; not rewritten or re-audited. */
  pricingRowsUnchanged?: number;
  /** خلايا السعر الصفري المستبعدة دون تغيير الأسعار المخزنة. */
  pricingRowsSkipped?: number;
  /** Alternative package-unit rows ignored after matching the catalog's saved unit. */
  pricingUnitRowsSkipped?: number;
  pricingBatchIds?: string[];
  pricingBatchesReplayed?: number;
}

/**
 * تطبيق الاستيراد عبر المحرك الموحّد مع محرك الملفات الكبيرة:
 * تقسيم إلى دفعات، إعادة محاولة تصاعدية، واستئناف من آخر مؤشر.
 */
export async function applyImport(opts: ApplyOptions): Promise<ApplyResult> {
  const {
    sandbox,
    parsed,
    config,
    file,
    userId,
    source = "data_center",
    notes,
    dryRun,
    signal,
    control,
    retryOffsets,
    onProgress,
  } = opts;

  // Recheck the raw rows at the commit boundary; a caller cannot bypass the
  // preview blocker and silently persist only one of multiple SKU units.
  if (
    !dryRun &&
    sandbox.template.targetTable === "products" &&
    !isPriceOnlyTemplate(sandbox.template) &&
    !isStockBalanceTemplate(sandbox.template) &&
    Object.values(sandbox.headerMap).includes("unit")
  ) {
    const sourceRows = parsed.rows.map((row) =>
      applyTemplate(sandbox.template, row, sandbox.headerMap),
    );
    const conflicts = findConflictingProductUnits(sourceRows);
    if (conflicts.length) {
      throw new ImportPlatformError(
        "product_units_required",
        formatProductUnitConflictMessage(conflicts),
      );
    }
  }

  if (!dryRun && !canProceedWithImport(sandbox, !!opts.humanApproved)) {
    throw new ImportPlatformError("blocked", sandbox.blockers[0] ?? "لا يمكن تطبيق هذا الاستيراد.");
  }
  if (
    sandbox.template.targetTable === "products" &&
    !isStockBalanceTemplate(sandbox.template) &&
    opts.productCategoryPlan
  ) {
    const categoryErrors = validateProductCategoryPlan(opts.productCategoryPlan, sandbox.rows);
    if (categoryErrors.length) {
      throw new ImportPlatformError("product_category_review_required", categoryErrors[0]!);
    }
  }

  // ---- بوابة خادمية إلزامية قبل أي كتابة: DQS + كشف تكرار SHA-256 ----------
  let gate: ImportGateResult | undefined;
  if (!dryRun) {
    try {
      gate = await evaluateImportGate({
        data: {
          table: isPriceOnlyTemplate(sandbox.template)
            ? "product_prices"
            : sandbox.template.targetTable,
          fileHash: parsed.hash,
          fileName: parsed.fileName,
          score: sandbox.quality.score,
          humanApproved: !!opts.humanApproved,
          duplicateAction: opts.duplicateAction,
        },
      });
    } catch (e: any) {
      const msg = String(e?.message ?? "import_gate_failed");
      const code = msg.startsWith("DQS_REJECTED")
        ? "dqs_rejected"
        : msg.startsWith("DQS_HOLD")
          ? "dqs_hold"
          : msg.startsWith("DUPLICATE_FILE")
            ? "duplicate_file"
            : "gate_failed";
      throw new ImportPlatformError(code, msg.replace(/^[A-Z_]+:\s*/, ""));
    }
    if (!gate.proceed) {
      await logAudit("import.duplicate_ignored", "import_jobs", gate.duplicate?.jobId, {
        table: isPriceOnlyTemplate(sandbox.template)
          ? "product_prices"
          : sandbox.template.targetTable,
        hash: parsed.hash,
        file: parsed.fileName,
      }).catch(() => undefined);
      return {
        jobId: null,
        inserted: 0,
        updated: 0,
        failed: 0,
        read: parsed.rows.length,
        durationMs: 0,
        status: "duplicate_ignored",
        qualityScore: sandbox.quality.score,
        gate,
        skipped: true,
      };
    }
  }

  const lf = config.import.largeFile;
  let lastErr: unknown = null;

  // ---- استيراد مركّب للأصناف: التصنيفات ثم الأصناف ثم الأسعار (مسار موحّد واحد)
  const targetTable = sandbox.template.targetTable;
  const isProducts = targetTable === "products";
  let productPriceInputs: ReturnType<typeof buildProductPriceInputs> = [];
  let zeroPriceCells: ReturnType<typeof buildProductPriceImportPlan>["zeroPriceCells"] = [];
  let zeroPriceOnlyRows = 0;
  let priceInputRows: Record<string, unknown>[] = sandbox.rows;
  if (isProducts) {
    try {
      // Validate the original workbook rows before sandbox duplicate policy can
      // collapse repeated SKUs. Identical SKU/tier prices dedupe safely; any
      // conflicting amount is rejected before a catalog or price write.
      if (isPriceOnlyTemplate(sandbox.template)) {
        priceInputRows = parsed.rows.map((row, index) => ({
          ...applyTemplate(sandbox.template, row, sandbox.headerMap),
          __sourceRowNumber: index + 2,
        }));
      } else if (!isStockBalanceTemplate(sandbox.template)) {
        const pricePlan = buildProductPriceImportPlan(priceInputRows);
        productPriceInputs = pricePlan.inputs;
        zeroPriceCells = pricePlan.zeroPriceCells;
        zeroPriceOnlyRows = priceInputRows.filter(hasOnlyZeroSalePrice).length;
      }
    } catch (error) {
      throw new ImportPlatformError(
        "invalid_product_price",
        error instanceof Error ? error.message : "قيمة سعر غير صالحة؛ لم يتم اعتماد الاستيراد.",
      );
    }
  }
  let rowsToWrite = sandbox.rows as Record<string, any>[];
  if (targetTable === "ai_stock_snapshot") {
    const missingQuantity = rowsToWrite.some((row) => {
      const value = row.quantity;
      return (
        value === null || value === undefined || value === "" || !Number.isFinite(Number(value))
      );
    });
    if (missingQuantity) {
      throw new ImportPlatformError(
        "stock_snapshot_quantity_required",
        "لا يمكن اعتماد لقطة مخزون تحتوي على كمية مفقودة أو غير رقمية؛ لن تُحوَّل الكمية المجهولة إلى صفر.",
      );
    }
  }
  let stagedProductCount = 0;
  let stockKnownProductCount = 0;
  let readyProductSkus: string[] = [];
  let publishedProductCount = 0;
  let stockUnitRowsSkipped = 0;
  let stockRowsPlanned = 0;
  let stockFractionalRows = 0;
  let stockOrderableProducts = 0;
  let stockBelowOneUnitProducts = 0;
  let pricingRowsWritten = 0;
  let pricingBatchesReplayed = 0;
  const pricingBatchIds: string[] = [];

  // ---- بوابة SSOT (المرحلة 2): عزل المسارات + المفاتيح القياسية + السلامة الزمنية
  try {
    assertWriteAllowed(targetTable, sandbox.template.erpSource);
  } catch (e) {
    if (e instanceof SsotViolationError) throw new ImportPlatformError(e.code, e.message);
    throw e;
  }
  rowsToWrite = canonicalizeRows(rowsToWrite);
  const temporal = enforceTemporalIntegrity(rowsToWrite);
  const temporalRejected = temporal.rejected.length;
  rowsToWrite = temporal.rows;
  if (!rowsToWrite.length && temporalRejected)
    throw new ImportPlatformError(
      "temporal_violation",
      `كل الصفوف تحمل تواريخ مستقبلية (${temporalRejected} صف) — رُفضت لحماية السلامة الزمنية.`,
    );
  // تثبيت إصدار الـ Profile مع الدفعة لضمان ثبات النتائج التاريخية.
  const pinnedProfile = pinProfile(sandbox.template, IMPORT_KEYS[targetTable]?.cols ?? []);

  // Price-only workbooks resolve every SKU to an existing product, then commit
  // the entire file through one idempotent atomic pricing transaction. No
  // product, category, unit, or stock data is written by this path.
  if (isPriceOnlyTemplate(sandbox.template)) {
    if (sandbox.rejected.length > 0) {
      throw new ImportPlatformError(
        "price_only_rows_rejected",
        `ملف الأسعار يحتوي على ${sandbox.rejected.length} صفوف مرفوضة؛ صحّح الصفوف المرفوضة قبل الاعتماد.`,
      );
    }

    const existingProducts: { id: string; sku: string | null; unit: string | null }[] = [];
    for (let offset = 0; offset < 100000; offset += 1000) {
      const { data: productsPage, error: productLookupError } = await supabase
        .from("products")
        .select("id,sku,unit")
        .is("deleted_at", null)
        .order("sku")
        .range(offset, offset + 999);
      if (productLookupError) {
        throw new ImportPlatformError(
          "price_only_catalog_lookup_failed",
          "تعذر قراءة فهرس الأصناف للتحقق من أرقام الملف ووحداتها؛ لم تُكتب أي أسعار.",
        );
      }
      existingProducts.push(...(productsPage ?? []));
      if ((productsPage ?? []).length < 1000) break;
      if (offset === 99000) {
        throw new ImportPlatformError(
          "price_only_catalog_limit",
          "تجاوز فهرس الأصناف حد القراءة الآمن؛ أوقفنا الاعتماد دون كتابة.",
        );
      }
    }

    let unitSelection: ReturnType<typeof selectPriceRowsForCatalogUnit>;
    try {
      unitSelection = selectPriceRowsForCatalogUnit(priceInputRows, existingProducts);
    } catch (error) {
      const message = error instanceof Error ? error.message : "تعذر مطابقة وحدات الأصناف.";
      const code = message.startsWith("أرقام الأصناف غير الموجودة")
        ? "price_only_unknown_skus"
        : "product_price_lookup_incomplete";
      throw new ImportPlatformError(code, message);
    }

    // Keep only source rows whose sale unit matches products.unit. Alternate
    // package-unit rows are logged as skipped; no conversion is inferred.
    priceInputRows = unitSelection.rows;
    const unitVariantRowsSkipped = unitSelection.skippedRows.length;
    try {
      const pricePlan = buildProductPriceImportPlan(priceInputRows);
      productPriceInputs = pricePlan.inputs;
      zeroPriceCells = pricePlan.zeroPriceCells;
      zeroPriceOnlyRows = priceInputRows.filter(hasOnlyZeroSalePrice).length;
    } catch (error) {
      throw new ImportPlatformError(
        "invalid_product_price",
        error instanceof Error ? error.message : "قيمة سعر غير صالحة؛ لم يتم اعتماد الاستيراد.",
      );
    }

    if (!productPriceInputs.length) {
      throw new ImportPlatformError(
        "price_only_empty",
        "لم يتم العثور على سعر بيع موجب للوحدات المطابقة في الكتالوج. قيم الصفر تُستبعد ولا تُحفظ كسعر.",
      );
    }
    if (sandbox.rejected.length > 0) {
      throw new ImportPlatformError(
        "price_only_rows_rejected",
        `ملف الأسعار يحتوي على ${sandbox.rejected.length} صفوف مرفوضة؛ صحّح الصفوف المرفوضة قبل الاعتماد.`,
      );
    }

    const missingPriceRows = priceInputRows.filter(
      (row) => !hasExplicitSalePrice(row) && !hasOnlyZeroSalePrice(row),
    );
    if (missingPriceRows.length) {
      throw new ImportPlatformError(
        "price_only_missing_prices",
        `يوجد ${missingPriceRows.length} صفوف لوحدات الكتالوج بلا قيمة سعر. أكمل السعر أو أدخل صفراً صريحاً لتمييز الصنف بلا سعر.`,
      );
    }

    const productIdsBySku = unitSelection.productIdsBySku;
    let priceRows: ReturnType<typeof resolveProductPriceInputs>;
    try {
      priceRows = resolveProductPriceInputs(productPriceInputs, productIdsBySku);
    } catch (error) {
      throw new ImportPlatformError(
        "product_price_lookup_incomplete",
        error instanceof Error ? error.message : "تعذر ربط كل أسعار البيع بالأصناف الموجودة.",
      );
    }
    if (priceRows.length > 2000) {
      throw new ImportPlatformError(
        "price_only_batch_too_large",
        `يحتوي الملف على ${priceRows.length} قيمة سعر. الحد الآمن للدفعة الذرية الواحدة هو 2000 قيمة؛ قسّم الملف إلى ملفات أصغر دون تغيير أرقام الأصناف.`,
      );
    }
    // Read current tier values before preview/commit. Identical values must
    // not be re-applied because the atomic RPC creates a new price_change_log
    // row for every submitted row, even when the value has not changed.
    const currentPriceRows: Array<{
      product_id: string;
      tier: string;
      price: number | string;
      is_locked: boolean | null;
    }> = [];
    const priceProductIds = [...new Set(priceRows.map((row) => row.product_id))];
    for (let offset = 0; offset < priceProductIds.length; offset += 100) {
      const idBatch = priceProductIds.slice(offset, offset + 100);
      const { data: savedRows, error: currentPricesError } = await supabase
        .from("product_prices")
        .select("product_id,tier,price,is_locked")
        .in("product_id", idBatch);
      if (currentPricesError) {
        throw new ImportPlatformError(
          "product_price_lookup_incomplete",
          "تعذر قراءة الأسعار الحالية للتحقق من التغييرات ومنع تكرار سجل التدقيق؛ لم تُكتب أي أسعار.",
        );
      }
      currentPriceRows.push(...(savedRows ?? []));
    }

    let pricePartition: ReturnType<typeof partitionProductPriceChanges>;
    try {
      pricePartition = partitionProductPriceChanges(priceRows, currentPriceRows);
    } catch (error) {
      throw new ImportPlatformError(
        "product_price_lookup_incomplete",
        error instanceof Error ? error.message : "تعذر مقارنة الأسعار الحالية بالملف.",
      );
    }
    const changedPriceRows = pricePartition.changedRows;
    const unchangedPriceRows = pricePartition.unchangedRows;
    const changedProducts = new Set(changedPriceRows.map((row) => row.product_id));
    const distinctProducts = new Set(priceRows.map((row) => row.product_id));
    if (dryRun) {
      return {
        gate,
        jobId: null,
        inserted: 0,
        updated: changedProducts.size,
        failed: 0,
        read: parsed.rows.length,
        durationMs: 0,
        status: "dry_run",
        qualityScore: sandbox.quality.score,
        failedChunkOffsets: [],
        stagedProducts: 0,
        stockKnownProducts: 0,
        publishedProducts: 0,
        pricingRowsWritten: 0,
        pricingRowsPlanned: priceRows.length,
        pricingRowsUnchanged: unchangedPriceRows.length,
        pricingRowsSkipped: zeroPriceCells.length,
        pricingUnitRowsSkipped: unitVariantRowsSkipped,
        pricingBatchIds: [],
        pricingBatchesReplayed: 0,
      };
    }

    const jobStartedAt = Date.now();
    const jobMeta = {
      notes: notes ?? "استيراد أسعار بيع فقط — لا تغيير في بيانات الأصناف أو المخزون",
      template: {
        key: sandbox.template.key,
        version: sandbox.template.version,
        erp: sandbox.template.erpSource,
      },
      quality: sandbox.quality,
      dqs: sandbox.dqs,
      file_hash: parsed.hash,
      explicit_price_rows: priceRows.length,
      zero_price_cells_skipped: zeroPriceCells.length,
      zero_price_only_rows: zeroPriceOnlyRows,
      alternative_unit_rows_skipped: unitVariantRowsSkipped,
      skipped_unit_rows: unitSelection.skippedRows,
      price_rows_to_write: changedPriceRows.length,
      price_rows_unchanged: unchangedPriceRows.length,
      products_matched: distinctProducts.size,
      pricing_mode: "existing_products_only",
    };
    const { data: priceJob, error: priceJobError } = await supabase
      .from("import_jobs")
      .insert({
        user_id: userId ?? null,
        source,
        table_name: "product_prices",
        file_name: parsed.fileName,
        file_size: parsed.size,
        file_hash: parsed.hash,
        status: "running",
        mode: "apply",
        strict: true,
        chunk_size: priceRows.length,
        rows_read: parsed.rows.length,
        rows_skipped:
          sandbox.rejected.length +
          zeroPriceOnlyRows +
          unitVariantRowsSkipped +
          unchangedPriceRows.length,
        rows_duplicated: sandbox.duplicates,
        started_at: new Date().toISOString(),
        meta: jobMeta as any,
      })
      .select("id")
      .single();
    if (priceJobError || !priceJob?.id) {
      throw new ImportPlatformError(
        "price_only_job_create_failed",
        "تعذر إنشاء سجل مهمة استيراد الأسعار؛ لم يتم تنفيذ أي كتابة.",
      );
    }

    try {
      // Only changed prices go through the atomic writer. Already-equal prices
      // are verified, but do not create duplicate financial/audit history.
      let batchId: string | null = null;
      let applied = 0;
      let replayed = false;
      if (changedPriceRows.length > 0) {
        batchId = await createProductPriceImportBatchId(
          parsed.hash,
          1,
          0,
          changedPriceRows,
        );
        const batchResult = await applyImportedProductPriceBatch(
          supabase,
          batchId,
          changedPriceRows,
          `استيراد أسعار بيع فقط من ${parsed.fileName}`,
        );
        if (batchResult.applied !== changedPriceRows.length) {
          throw new Error("لم تؤكد قاعدة البيانات اعتماد كل تغييرات الأسعار في الملف.");
        }
        applied = batchResult.applied;
        replayed = batchResult.replayed;
      }
      // Verify every planned price, including rows already present before this
      // import. This also detects concurrent edits after the preflight read.
      await verifyProductPricesPersisted(supabase, priceRows);

      const durationMs = Date.now() - jobStartedAt;
      const { error: jobFinalizeError } = await supabase
        .from("import_jobs")
        .update({
          status: "completed",
          finished_at: new Date().toISOString(),
          duration_ms: durationMs,
          rows_updated: changedProducts.size,
          rows_inserted: 0,
          rows_failed: 0,
          error_summary: null,
          meta: {
            ...jobMeta,
            pricing_rows_verified: priceRows.length,
            pricing_rows_written: applied,
            pricing_rows_unchanged: unchangedPriceRows.length,
            pricing_batch_id: batchId,
            pricing_batch_replayed: replayed,
          } as any,
        })
        .eq("id", priceJob.id);
      if (jobFinalizeError) {
        throw new Error(`تم حفظ الأسعار لكن تعذر إنهاء سجل المهمة: ${jobFinalizeError.message}`);
      }

      await logAudit("import.prices_only.apply", "import_jobs", priceJob.id, {
        file: parsed.fileName,
        products_updated: changedProducts.size,
        price_rows_verified: priceRows.length,
        price_rows_written: applied,
        price_rows_unchanged: unchangedPriceRows.length,
        zero_price_cells_skipped: zeroPriceCells.length,
        zero_price_only_rows: zeroPriceOnlyRows,
        alternative_unit_rows_skipped: unitVariantRowsSkipped,
        batch_id: batchId,
        batch_replayed: replayed,
        no_catalog_or_stock_writes: true,
      }).catch(() => undefined);

      return {
        gate,
        jobId: priceJob.id,
        inserted: 0,
        updated: changedProducts.size,
        failed: 0,
        read: parsed.rows.length,
        durationMs,
        status: "completed",
        qualityScore: sandbox.quality.score,
        failedChunkOffsets: [],
        stagedProducts: 0,
        stockKnownProducts: 0,
        publishedProducts: 0,
        pricingRowsWritten: applied,
        pricingRowsPlanned: priceRows.length,
        pricingRowsUnchanged: unchangedPriceRows.length,
        pricingRowsSkipped: zeroPriceCells.length,
        pricingUnitRowsSkipped: unitVariantRowsSkipped,
        pricingBatchIds: batchId ? [batchId] : [],
        pricingBatchesReplayed: replayed ? 1 : 0,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await supabase
        .from("import_jobs")
        .update({
          status: "failed",
          finished_at: new Date().toISOString(),
          duration_ms: Date.now() - jobStartedAt,
          rows_failed: changedPriceRows.length,
          error_summary: message.slice(0, 1800),
          meta: { ...jobMeta, error: message.slice(0, 1800) } as any,
        })
        .eq("id", priceJob.id);
      throw new ImportPlatformError("product_price_apply_failed", message);
    }
  }

  if (isProducts) {
    // Resolve existing SKUs before staging. A lookup failure must stop the import:
    // treating existing products as new could accidentally hide or deactivate them.
    const skuValues = Array.from(
      new Set(rowsToWrite.map((row) => String(row.sku ?? "").trim()).filter(Boolean)),
    );
    const existingProducts = new Map<
      string,
      {
        id: string;
        sku: string;
        unit: string | null;
        is_active: boolean;
        is_customer_visible: boolean;
      }
    >();
    const existingProductIdentities: Array<{ id: string; sku: string | null; unit: string | null }> = [];
    const lookupBatchSize = 100;
    for (let offset = 0; offset < skuValues.length; offset += lookupBatchSize) {
      const batch = skuValues.slice(offset, offset + lookupBatchSize);
      const { data: existingRows, error: lookupError } = await supabase
        .from("products")
        .select("id,sku,unit,is_active,is_customer_visible")
        .in("sku", batch)
        .is("deleted_at", null);
      if (lookupError) {
        throw new ImportPlatformError(
          "product_catalog_lookup_failed",
          "تعذر التحقق من الأصناف الموجودة بأمان؛ أُوقف الاستيراد دون محاولة الكتابة.",
        );
      }
      for (const product of existingRows ?? []) {
        if (!product.sku) continue;
        if (
          typeof product.is_active !== "boolean" ||
          typeof product.is_customer_visible !== "boolean"
        ) {
          throw new ImportPlatformError(
            "product_catalog_flags_invalid",
            `تعذر قراءة حالة النشر الحالية للصنف ${product.sku}؛ أوقفنا الاستيراد دون كتابة.`,
          );
        }
        existingProductIdentities.push({
          id: product.id,
          sku: String(product.sku).trim(),
          unit: product.unit,
        });
        existingProducts.set(String(product.sku).trim(), {
          id: product.id,
          sku: String(product.sku).trim(),
          unit: product.unit,
          is_active: product.is_active,
          is_customer_visible: product.is_customer_visible,
        });
      }
    }
    const existingSkus = new Set(existingProducts.keys());

    if (isStockBalanceTemplate(sandbox.template)) {
      const sourceStockRows = parsed.rows.map((row, index) => ({
        ...applyTemplate(sandbox.template, row, sandbox.headerMap),
        __sourceRowNumber: index + 2,
      }));
      let selection: ReturnType<typeof selectStockRowsForCatalogUnit>;
      try {
        selection = selectStockRowsForCatalogUnit(sourceStockRows, existingProductIdentities);
      } catch (error) {
        throw new ImportPlatformError(
          "stock_unit_match_failed",
          error instanceof Error ? error.message : "تعذر مطابقة وحدات أرصدة المخزون؛ لم تُكتب أي بيانات.",
        );
      }

      const stockCheck = validateExistingStockImport(selection.rows, existingSkus);
      if (stockCheck.invalidRows > 0 || stockCheck.unknownSkus.length > 0) {
        throw new ImportPlatformError(
          "stock_balance_required",
          "ملف أرصدة المخزون يحتوي على صنف غير موجود أو كمية غير صالحة؛ لم تُكتب أي بيانات.",
        );
      }

      stockUnitRowsSkipped = selection.skippedRows.length;
      stockRowsPlanned = selection.rows.length;
      stockFractionalRows = selection.fractionalRows;
      stockOrderableProducts = selection.orderableProducts;
      stockBelowOneUnitProducts = selection.belowOneUnitProducts;
      stockKnownProductCount = selection.rows.length;
      priceInputRows = selection.rows;
      try {
        const pricePlan = buildProductPriceImportPlan(priceInputRows);
        productPriceInputs = pricePlan.inputs;
        zeroPriceCells = pricePlan.zeroPriceCells;
        zeroPriceOnlyRows = priceInputRows.filter(hasOnlyZeroSalePrice).length;
      } catch (error) {
        throw new ImportPlatformError(
          "invalid_product_price",
          error instanceof Error ? error.message : "قيمة سعر غير صالحة؛ لم يتم اعتماد الاستيراد.",
        );
      }

      // Fail closed until the deployed DB schema can preserve the file's 3-decimal balances.
      if (!dryRun && stockFractionalRows > 0) {
        const { data: fractionalSchemaReady, error: fractionalSchemaError } = await supabase.rpc(
          "assert_fractional_product_stock_schema" as any,
        );
        if (fractionalSchemaError || fractionalSchemaReady !== true) {
          throw new ImportPlatformError(
            "fractional_stock_schema_required",
            "يتطلب هذا الملف تفعيل تخزين رصيد المخزون بثلاث منازل عشرية في قاعدة البيانات قبل الاعتماد. لم تُكتب أي أرصدة أو أسعار.",
          );
        }
      }

      // Stock-only update: do not overwrite product names, units, visibility or activation flags.
      rowsToWrite = canonicalizeRows(
        selection.rows.map((row) => ({
          sku: row.sku,
          stock: row.stock,
          stock_known: true,
        })),
      );
    } else {
      const safety = stageUnsafeNewProducts(rowsToWrite, existingProducts);
      rowsToWrite = safety.rows as Record<string, any>[];
      stagedProductCount = safety.stagedSkus.length;
      stockKnownProductCount = safety.stockKnownCount;
      readyProductSkus = safety.readyToPublishSkus;
    }

    const explicitCategoryNames = Array.from(
      new Set(rowsToWrite.map((row) => String(row.category ?? "").trim()).filter(Boolean)),
    );
    if (explicitCategoryNames.length && !dryRun) {
      const categoryResult = await runImportJob({
        client: supabase,
        table: "categories",
        rows: explicitCategoryNames.map((name) => ({ name })),
        userId: userId ?? null,
        source,
        notes: `تصنيفات صريحة مستوردة مع ${parsed.fileName}`,
        strict: true,
      });
      assertImportJobFullyWritten(
        categoryResult,
        explicitCategoryNames.length,
        "اعتماد التصنيفات الصريحة",
      );
    }

    const { data: categoriesData, error: categoriesError } = await supabase
      .from("categories")
      .select("id,name,parent_id,sort_order,sku_prefix,sku_category_key");
    if (categoriesError) {
      throw new ImportPlatformError(
        "category_lookup_failed",
        "تعذر قراءة التصنيفات الحالية؛ أُوقف الاستيراد قبل كتابة المنتجات.",
      );
    }
    const categories = (categoriesData ?? []).map((category) => ({
      id: category.id,
      name: category.name,
      parent_id: category.parent_id,
      sort_order: category.sort_order,
      sku_prefix: category.sku_prefix,
      sku_category_key: category.sku_category_key,
    }));
    const categoryIdsByName = new Map(
      categories.map((category) => [String(category.name).trim(), category.id]),
    );
    const inferredPlan =
      !isStockBalanceTemplate(sandbox.template) && opts.productCategoryPlan?.enabled
        ? opts.productCategoryPlan
        : null;
    const inferredCategoryIds = new Map<string, string>();

    if (inferredPlan) {
      for (const node of inferredPlan.nodes) {
        const parentId = node.parentKey ? (inferredCategoryIds.get(node.parentKey) ?? null) : null;
        if (node.parentKey && !parentId) {
          throw new ImportPlatformError(
            "category_parent_unresolved",
            `تعذر ربط التصنيف الفرعي ${node.skuPrefix} بالمجموعة الأب؛ لم تُكتب الأصناف.`,
          );
        }

        const previewExisting = node.existingId
          ? categories.find((category) => category.id === node.existingId)
          : undefined;
        if (node.existingId && !previewExisting) {
          throw new ImportPlatformError(
            "category_preview_stale",
            "تغيّر التصنيف " + node.skuPrefix + " منذ المعاينة؛ حدّث المعاينة قبل الاعتماد.",
          );
        }
        const existing =
          previewExisting ??
          categories.find((category) => category.sku_category_key === categoryIdentityKey(node)) ??
          categories.find(
            (category) =>
              (category.parent_id ?? null) === parentId &&
              normalizeMatchKey(category.name) === normalizeMatchKey(node.name),
          );
        if (existing && (existing.parent_id ?? null) !== parentId) {
          throw new ImportPlatformError(
            "category_parent_conflict",
            "التصنيف " +
              node.skuPrefix +
              " محفوظ تحت مجموعة أب مختلفة؛ أوقفنا الاستيراد لحماية تسلسل التصنيفات.",
          );
        }
        if (
          node.existingId &&
          existing?.id === node.existingId &&
          node.existingName &&
          existing.name !== node.existingName
        ) {
          throw new ImportPlatformError(
            "category_preview_stale",
            "تغيّر اسم التصنيف " + node.skuPrefix + " منذ المعاينة؛ حدّث المعاينة قبل الاعتماد.",
          );
        }
        const duplicateName = categories.find(
          (category) =>
            normalizeMatchKey(category.name) === normalizeMatchKey(node.name) &&
            category.id !== existing?.id,
        );
        if (!existing && duplicateName) {
          throw new ImportPlatformError(
            "category_name_conflict",
            `اسم التصنيف «${node.name}» مستخدم بالفعل. عدّل الاسم في المعاينة قبل الاعتماد.`,
          );
        }

        if (dryRun) {
          if (existing) inferredCategoryIds.set(node.key, existing.id);
          continue;
        }

        const payload = {
          name: node.name.trim(),
          parent_id: parentId,
          sort_order: Number(node.skuPrefix),
          sku_prefix: node.skuPrefix,
          sku_category_key: categoryIdentityKey(node),
        };
        let categoryId: string;
        if (existing) {
          const { data: updated, error } = await supabase
            .from("categories")
            .update(payload)
            .eq("id", existing.id)
            .select("id")
            .single();
          if (error || !updated?.id) {
            throw new ImportPlatformError(
              "category_update_failed",
              `تعذر التحقق من تحديث التصنيف ${node.skuPrefix}: ${error?.message ?? "لم تُرجع قاعدة البيانات الصف المحدّث"}`,
            );
          }
          categoryId = updated.id;
          existing.name = payload.name;
          existing.parent_id = payload.parent_id;
          existing.sort_order = payload.sort_order;
          existing.sku_prefix = payload.sku_prefix;
          existing.sku_category_key = payload.sku_category_key;
        } else {
          const creationResult = await runImportJob({
            client: supabase,
            table: "categories",
            rows: [payload],
            userId: userId ?? null,
            source,
            notes: `إنشاء تصنيف مستخرج من رقم الصنف — ${node.skuPrefix}`,
            strict: true,
          });
          if (
            creationResult.status !== "completed" ||
            creationResult.read !== 1 ||
            creationResult.failed !== 0 ||
            creationResult.written !== 1
          ) {
            throw new ImportPlatformError(
              "category_create_failed",
              `لم يكتمل إنشاء التصنيف ${node.skuPrefix} عبر محرك الاستيراد الموحد.`,
            );
          }
          const { data: createdRows, error: createdLookupError } = await supabase
            .from("categories")
            .select("id,name,parent_id,sort_order,sku_prefix,sku_category_key")
            .eq("sku_category_key", categoryIdentityKey(node))
            .limit(2);
          const created = createdRows?.length === 1 ? createdRows[0] : null;
          if (createdLookupError || !created) {
            throw new ImportPlatformError(
              "category_create_verification_failed",
              `لم يتم التحقق من حفظ التصنيف ${node.skuPrefix} في قاعدة البيانات.`,
            );
          }
          categoryId = created.id;
          categories.push(created);
        }
        inferredCategoryIds.set(node.key, categoryId);
      }

      if (!dryRun && inferredPlan.nodes.length) {
        await logAudit(
          "import.product_categories_inferred",
          "categories",
          inferredCategoryIds.get(inferredPlan.nodes[0]!.key),
          {
            file: parsed.fileName,
            nodes: inferredPlan.nodes.length,
            products: inferredPlan.assignments.length,
            levels:
              inferredPlan.settings.groupEnabled && inferredPlan.settings.subcategoryEnabled
                ? ["group", "subcategory"]
                : inferredPlan.settings.groupEnabled
                  ? ["group"]
                  : ["subcategory"],
          },
        );
      }
    }

    const assignmentsBySku = new Map(
      inferredPlan?.assignments.map((assignment) => [assignment.sku, assignment.nodeKey]) ?? [],
    );
    rowsToWrite = rowsToWrite.map((row) => {
      const { category, price_wholesale_wholesale, price_wholesale, price_retail, ...rest } = row;
      const explicitName = String(category ?? "").trim();
      const sku = String(row.sku ?? "").trim();
      let categoryId: string | undefined;
      if (explicitName) {
        categoryId = categoryIdsByName.get(explicitName);
        if (!categoryId && !dryRun) {
          throw new ImportPlatformError(
            "category_explicit_unresolved",
            `تعذر ربط التصنيف الصريح «${explicitName}»؛ أُوقف الاستيراد قبل كتابة المنتجات.`,
          );
        }
      } else if (inferredPlan) {
        const nodeKey = assignmentsBySku.get(sku);
        if (nodeKey) {
          categoryId = inferredCategoryIds.get(nodeKey);
          if (!categoryId && !dryRun) {
            throw new ImportPlatformError(
              "category_assignment_unresolved",
              `لم يُحفظ التصنيف المستخرج للصنف ${sku}؛ أُوقف الاستيراد قبل كتابة المنتجات.`,
            );
          }
        }
      }
      return { ...rest, ...(categoryId ? { category_id: categoryId } : {}) };
    });
    // مطابقة مرنة: الصفوف بلا «رقم الصنف» تُربط بصنف قائم عبر الباركود ثم الاسم.
    const needsKey = rowsToWrite.some((r) => !String(r.sku ?? "").trim());
    if (needsKey) {
      const { data: existing } = await supabase
        .from("products")
        .select("sku, barcode, name")
        .is("deleted_at", null);
      const byBarcode = new Map<string, string>();
      const byName = new Map<string, string>();
      for (const p of (existing ?? []) as any[]) {
        if (!p.sku) continue;
        if (p.barcode) byBarcode.set(looseMatchKey(p.barcode), p.sku);
        if (p.name) byName.set(normalizeMatchKey(p.name), p.sku);
      }
      rowsToWrite = rowsToWrite.map((r) => {
        if (String(r.sku ?? "").trim()) return r;
        const viaBarcode = r.barcode ? byBarcode.get(looseMatchKey(r.barcode)) : undefined;
        const viaName = r.name ? byName.get(normalizeMatchKey(r.name)) : undefined;
        const sku = viaBarcode ?? viaName;
        return sku ? { ...r, sku } : r;
      });
    }
  }

  // جدول العملاء مرتبط بحسابات الدخول، فيُكتب عبر مسار خادمي مخصّص
  // (إنشاء حساب للعميل الجديد + تحديث القائم) بدل RPC الاستيراد العام.
  // كلمات المرور المؤقتة للحسابات الجديدة — تُجمع لتسليمها للإدارة بملف واحد.
  const newCredentials: { customer_code: string; phone: string; temp_password: string }[] = [];
  const customerWriter =
    targetTable === "profiles"
      ? async (chunk: any[], baseIndex: number) => {
          const r = await importCustomers({ data: { rows: chunk, baseIndex } });
          if (r.credentials?.length) newCredentials.push(...r.credentials);
          return {
            inserted: r.inserted,
            updated: r.updated,
            failedRows: r.failed.map((f) => ({
              row: f.row,
              reason: f.reason,
              raw: chunk[f.row - baseIndex] ?? {},
            })),
          };
        }
      : undefined;

  for (let attempt = 0; attempt <= lf.retryAttempts; attempt++) {
    try {
      let res: ImportJobResult;
      try {
        res = await runImportJob({
          client: supabase,
          table: targetTable,
          rows: rowsToWrite,
          file: file ?? null,
          userId: userId ?? null,
          source,
          notes:
            notes ??
            `مركز البيانات الموحّد — قالب ${sandbox.template.name} v${sandbox.template.version} (${parsed.fileName})`,
          chunkSize: customerWriter ? Math.min(lf.chunkSize, 50) : lf.chunkSize,
          strict: isProducts && !isPriceOnlyTemplate(sandbox.template),
          dryRun: !!dryRun,
          signal,
          control,
          retryOffsets,
          onProgress,
          writer: customerWriter,
        });
      } catch (error) {
        if (isProducts && !isPriceOnlyTemplate(sandbox.template) && !dryRun) {
          throw new ImportPlatformError(
            "product_write_failed",
            `تعذر حفظ دفعة الأصناف والمخزون؛ لم نبدأ حفظ الأسعار. ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        throw error;
      }

      // A mixed catalog/stock/price import must prove every product row was
      // persisted before the separate atomic pricing batch is allowed to run.
      if (isProducts && !isPriceOnlyTemplate(sandbox.template) && !dryRun) {
        try {
          assertImportJobFullyWritten(res, rowsToWrite.length, "حفظ الأصناف والمخزون");
        } catch (error) {
          throw new ImportPlatformError(
            "product_rows_not_fully_written",
            error instanceof Error
              ? error.message
              : "لم يتم تأكيد حفظ جميع الأصناف؛ أوقفنا اعتماد الأسعار.",
          );
        }
      }

      // Persist only the tier explicitly selected in the mapping screen.
      // A generic "السعر" column is never copied into every customer tier.
      if (isProducts && !dryRun && productPriceInputs.length) {
        const skuValues = Array.from(new Set(productPriceInputs.map((row) => row.sku)));
        const skuToId = new Map<string, string>();
        for (let offset = 0; offset < skuValues.length; offset += 100) {
          const batch = skuValues.slice(offset, offset + 100);
          const { data: prods, error: productLookupError } = await supabase
            .from("products")
            .select("id, sku")
            .in("sku", batch)
            .is("deleted_at", null);
          if (productLookupError) {
            throw new ImportPlatformError(
              "product_price_lookup_failed",
              "تعذر ربط أسعار البيع بالأصناف المحفوظة.",
            );
          }
          for (const product of prods ?? []) {
            if (product.sku) skuToId.set(String(product.sku).trim(), product.id);
          }
        }

        let priceRows: ReturnType<typeof resolveProductPriceInputs>;
        try {
          priceRows = resolveProductPriceInputs(productPriceInputs, skuToId);
        } catch (error) {
          throw new ImportPlatformError(
            "product_price_lookup_incomplete",
            error instanceof Error ? error.message : "تعذر مطابقة كل أسعار البيع بالأصناف.",
          );
        }

        const priceChunkSize = 500;
        const priceImportReason = "استيراد أسعار الأصناف من مركز البيانات";
        for (
          let offset = 0, batchIndex = 0;
          offset < priceRows.length;
          offset += priceChunkSize, batchIndex += 1
        ) {
          const batchRows = priceRows.slice(offset, offset + priceChunkSize);
          const batchId = await createProductPriceImportBatchId(
            parsed.hash,
            gate?.version ?? 1,
            batchIndex,
            batchRows,
          );
          try {
            const batchResult = await applyImportedProductPriceBatch(
              supabase,
              batchId,
              batchRows,
              priceImportReason,
            );
            pricingBatchIds.push(batchId);
            pricingRowsWritten += batchResult.applied;
            if (batchResult.replayed) pricingBatchesReplayed += 1;
          } catch (error) {
            throw new ImportPlatformError(
              "product_price_apply_failed",
              `فشل حفظ دفعة أسعار البيع ${batchIndex + 1} (الصفوف ${offset + 1}–${offset + batchRows.length}): ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        await verifyProductPricesPersisted(supabase, priceRows);
      }

      // Verify the persisted database state, not the spreadsheet preview, before
      // publishing any new product. A positive base tier is required; explicit
      // wholesale/retail overrides are optional and belong to Pricing Engine.
      if (readyProductSkus.length) {
        const candidates: { id: string; sku: string | null }[] = [];
        for (let offset = 0; offset < readyProductSkus.length; offset += 100) {
          const batch = readyProductSkus.slice(offset, offset + 100);
          const { data, error } = await supabase
            .from("products")
            .select("id,sku,stock_known")
            .in("sku", batch)
            .eq("stock_known", true)
            .is("deleted_at", null);
          if (error) {
            throw new ImportPlatformError(
              "product_publish_verification_failed",
              "تعذر التحقق من رصيد المخزون المحفوظ؛ ستبقى الأصناف مخفية.",
            );
          }
          candidates.push(
            ...(data ?? [])
              .filter((product) => product.sku)
              .map((product) => ({ id: product.id, sku: product.sku })),
          );
        }

        const completeProductIds: string[] = [];
        for (let offset = 0; offset < candidates.length; offset += 100) {
          const batch = candidates.slice(offset, offset + 100);
          const ids = batch.map((product) => product.id);
          const { data, error } = await supabase
            .from("product_prices")
            .select("product_id,tier,price")
            .in("product_id", ids);
          if (error) {
            throw new ImportPlatformError(
              "product_price_verification_failed",
              "تعذر التحقق من أسعار الفئات المخزنة؛ ستبقى الأصناف مخفية.",
            );
          }
          const tiersByProduct = new Map<string, Set<string>>();
          for (const price of data ?? []) {
            if (!Number.isFinite(Number(price.price)) || Number(price.price) <= 0) continue;
            const tiers = tiersByProduct.get(price.product_id) ?? new Set<string>();
            tiers.add(String(price.tier));
            tiersByProduct.set(price.product_id, tiers);
          }
          for (const product of batch) {
            const tiers = tiersByProduct.get(product.id);
            if (tiers?.has("wholesale_wholesale")) {
              completeProductIds.push(product.id);
            }
          }
        }

        const verifiedCount = completeProductIds.length;
        const readyCount = readyProductSkus.length;
        if (verifiedCount < readyCount) {
          stagedProductCount += readyCount - verifiedCount;
        }

        if (verifiedCount) {
          const verifiedCandidates = candidates.filter((product) =>
            completeProductIds.includes(product.id),
          );
          const publishResult = await runImportJob({
            client: supabase,
            table: "products",
            rows: verifiedCandidates.map((product) => ({
              sku: product.sku,
              is_active: true,
              is_customer_visible: true,
            })),
            userId: userId ?? null,
            source,
            notes: `نشر أصناف بعد التحقق من المخزون والسعر الأساسي — ${parsed.fileName}`,
          });
          publishedProductCount = publishResult.inserted + publishResult.updated;
          if (publishResult.failed > 0 || publishedProductCount !== verifiedCount) {
            throw new ImportPlatformError(
              "product_publish_failed",
              "تعذر نشر جميع الأصناف التي اجتازت التحقق؛ راجع سجل المهمة، وتبقى الأصناف غير المكتملة مخفية.",
            );
          }
        }
      }

      // منع «النجاح الوهمي»: لا نعلن نجاح الاستيراد إذا لم تُكتب أي سطر فعليًا.
      if (!dryRun && rowsToWrite.length > 0 && res.inserted + res.updated === 0) {
        const { data: firstFail } = await supabase
          .from("import_job_rows")
          .select("reason")
          .eq("job_id", res.jobId ?? "")
          .limit(1)
          .maybeSingle();
        throw new ImportPlatformError(
          "no_rows_written",
          `لم يُكتب أي سجل في قاعدة البيانات (0 إضافة / 0 تحديث) رغم اعتماد ${rowsToWrite.length} صف.` +
            (firstFail?.reason ? ` السبب: ${firstFail.reason}` : ""),
        );
      }

      // تسليم كلمات المرور المؤقتة للحسابات الجديدة كملف واحد للإدارة (مرة واحدة فقط).
      if (!dryRun && newCredentials.length) {
        const { writeSheetFile } = await import("@/lib/platform/sheets");
        await writeSheetFile(
          [
            {
              name: "كلمات المرور المؤقتة",
              aoa: [
                ["رقم العميل", "الهاتف", "كلمة المرور المؤقتة"],
                ...newCredentials.map((c) => [c.customer_code, c.phone, c.temp_password]),
              ],
            },
          ],
          `temp-passwords-${new Date().toISOString().slice(0, 10)}.xlsx`,
        );
      }

      // تقرير الجودة يُخزَّن مع المهمة (بند 9) ويُسجَّل في التدقيق (بند 5).
      if (res.jobId && config.import.qualityReportEnabled) {
        await supabase
          .from("import_jobs")
          .update({
            meta: {
              notes: notes ?? null,
              template: {
                key: sandbox.template.key,
                version: sandbox.template.version,
                erp: sandbox.template.erpSource,
              },
              policy: sandbox.policy,
              quality: sandbox.quality as unknown as any,
              dqs: sandbox.dqs as unknown as any,
              file_hash: parsed.hash,
              duplicate: (gate?.duplicate ?? null) as unknown as any,
              duplicate_action: gate?.duplicateAction ?? null,
              file_version: gate?.version ?? 1,
              unmatched_headers: sandbox.unmatchedHeaders,
              // ثبات النتائج التاريخية: نسخة مجمّدة من الـ Profile وقت التنفيذ.
              pinned_profile: pinnedProfile as unknown as any,
              temporal_rejected: temporalRejected,
              staged_products: stagedProductCount,
              stock_known_products: stockKnownProductCount,
              stock_unit_rows_skipped: stockUnitRowsSkipped,
              stock_rows_planned: stockRowsPlanned,
              stock_fractional_rows: stockFractionalRows,
              stock_orderable_products: stockOrderableProducts,
              stock_below_one_unit_products: stockBelowOneUnitProducts,
              published_products: publishedProductCount,
              product_price_import: {
                rows_verified: pricingRowsWritten,
                zero_price_cells_skipped: zeroPriceCells.length,
                zero_price_only_rows: zeroPriceOnlyRows,
                batch_ids: pricingBatchIds,
                batches_replayed: pricingBatchesReplayed,
              },
            } as unknown as any,
          })
          .eq("id", res.jobId);
      }

      await logAudit(
        dryRun ? "import.validate" : "import.apply",
        "import_jobs",
        res.jobId ?? undefined,
        {
          table: sandbox.template.targetTable,
          template: sandbox.template.key,
          version: sandbox.template.version,
          policy: sandbox.policy,
          rows: sandbox.rows.length,
          rejected: sandbox.rejected.length,
          quality: sandbox.quality.score,
          file: parsed.fileName,
          staged_products: stagedProductCount,
          stock_known_products: stockKnownProductCount,
          stock_unit_rows_skipped: stockUnitRowsSkipped,
          stock_rows_planned: stockRowsPlanned,
          stock_fractional_rows: stockFractionalRows,
          stock_orderable_products: stockOrderableProducts,
          stock_below_one_unit_products: stockBelowOneUnitProducts,
          published_products: publishedProductCount,
          pricing_rows_verified: pricingRowsWritten,
          zero_price_cells_skipped: zeroPriceCells.length,
          zero_price_only_rows: zeroPriceOnlyRows,
          pricing_batches: pricingBatchIds.length,
          pricing_batches_replayed: pricingBatchesReplayed,
        },
      ).catch(() => undefined);

      return {
        gate,
        jobId: res.jobId,
        inserted: res.inserted,
        updated: res.updated,
        failed: res.failed,
        read: res.read,
        durationMs: res.durationMs,
        status: res.status,
        qualityScore: sandbox.quality.score,
        failedChunkOffsets: res.failedChunkOffsets ?? [],
        stagedProducts: stagedProductCount,
        stockKnownProducts: stockKnownProductCount,
        publishedProducts: publishedProductCount,
        stockRowsPlanned,
        stockUnitRowsSkipped,
        stockFractionalRows,
        stockOrderableProducts,
        stockBelowOneUnitProducts,
        pricingRowsWritten,
        pricingRowsSkipped: zeroPriceCells.length,
        pricingBatchIds,
        pricingBatchesReplayed,
      };
    } catch (e) {
      lastErr = e;
      if (e instanceof ImportPlatformError) throw e;
      if (signal?.aborted || String((e as Error)?.message).includes("cancelled_by_user")) throw e;
      if (attempt >= lf.retryAttempts) break;
      await new Promise((r) => setTimeout(r, lf.retryBackoffMs * Math.pow(2, attempt)));
    }
  }
  throw lastErr;
}
