import { normalizeKey } from "./fields";

export type ProductCategoryLevel = "group" | "subcategory";
export type ProductCategoryFallbackReason = "single_item" | "tie" | "no_signal" | null;

export interface ProductCategoryInferenceSettings {
  enabled: boolean;
  groupEnabled: boolean;
  groupPrefixLength: number;
  subcategoryEnabled: boolean;
  subcategoryPrefixLength: number;
  excludedWords: string;
  synonyms: string;
}

export interface ExistingProductCategory {
  id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  sku_prefix?: string | null;
  sku_category_key?: string | null;
}

export interface ProductCategoryTermCount {
  term: string;
  count: number;
}

export interface ProductCategorySuggestionNode {
  key: string;
  skuPrefix: string;
  level: ProductCategoryLevel;
  parentKey: string | null;
  suggestedName: string;
  name: string;
  productCount: number;
  topTerms: ProductCategoryTermCount[];
  fallbackReason: ProductCategoryFallbackReason;
  existingId?: string;
  existingName?: string;
  nameEdited: boolean;
}

export interface ProductCategoryAssignment {
  sku: string;
  nodeKey: string;
}

export type ProductCategoryUnassignedReason = "missing_sku" | "invalid_sku" | "short_sku";

export interface ProductCategoryUnassignedProduct {
  sku: string | null;
  name: string;
  reason: ProductCategoryUnassignedReason;
}

export interface ProductCategoryPlan {
  enabled: boolean;
  settings: ProductCategoryInferenceSettings;
  nodes: ProductCategorySuggestionNode[];
  assignments: ProductCategoryAssignment[];
  unassignedProducts: ProductCategoryUnassignedProduct[];
  explicitCategoryRows: number;
  rowsWithoutSku: number;
  rowsWithoutMatchingPrefix: number;
  unassignedRows: number;
  errors: string[];
}

const DEFAULT_EXCLUDED_WORDS = [
  "ك",
  "كجم",
  "كغ",
  "كيلو",
  "كيلوجرام",
  "جم",
  "جرام",
  "غرام",
  "حبة",
  "حبات",
  "قطعة",
  "قطع",
  "عبوة",
  "عبوات",
  "كرتون",
  "صندوق",
  "كيس",
  "اكياس",
  "أكياس",
  "لتر",
  "مل",
  "ملي",
  "وزن",
  "عدد",
  "وحدة",
  "وحدات",
  "وحده",
  "علبة",
  "علب",
  "عبوة",
  "عبوات",
  "كرتونة",
  "كرتونه",
  "كراتين",
  "رول",
  "رولات",
  "لفة",
  "لفات",
  "ربطة",
  "ربطات",
  "طقم",
  "أطقم",
  "دستة",
  "درزن",
  "شيكارة",
  "شوال",
  "جالون",
  "تنكة",
  "طن",
  "متر",
  "سم",
  "مم",
  "بوصة",
  "كمية",
  "الكميه",
  "حجم",
  "رقم",
  "اسم",
  "نوع",
  "هذا",
  "هذه",
  "ذلك",
  "كل",
  "الى",
  "إلى",
  "عن",
  "ctn",
  "carton",
  "cartons",
  "dozen",
  "bundle",
  "bundles",
  "roll",
  "rolls",
  "set",
  "sets",
  "sack",
  "sacks",
  "bag",
  "bags",
  "bottle",
  "bottles",
  "can",
  "cans",
  "tin",
  "tins",
  "unit",
  "units",
  "piece",
  "pieces",
  "صنف",
  "منتج",
  "مواد",
  "مادة",
  "من",
  "في",
  "على",
  "مع",
  "و",
  "او",
  "أو",
  "×",
  "x",
  "pcs",
  "pc",
  "kg",
  "g",
  "gm",
  "gram",
  "grams",
  "pack",
  "packs",
  "box",
  "case",
  "liter",
  "litre",
  "ml",
].join("\n");

const DEFAULT_SYNONYMS = ["القمح=قمح،بر،جشوش", "الدقيق=دقيق،طحين", "السكر=سكر"].join("\n");

export const DEFAULT_PRODUCT_CATEGORY_SETTINGS: ProductCategoryInferenceSettings = {
  enabled: true,
  groupEnabled: true,
  groupPrefixLength: 3,
  subcategoryEnabled: true,
  subcategoryPrefixLength: 5,
  excludedWords: DEFAULT_EXCLUDED_WORDS,
  synonyms: DEFAULT_SYNONYMS,
};

const ARABIC_DIGITS: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
};

interface SynonymEntry {
  key: string;
  label: string;
}

interface TokenStat extends ProductCategoryTermCount {
  key: string;
  firstSeen: number;
}

interface ProductRecord {
  sku: string;
  digits: string;
  terms: TokenStat[];
}

interface Bucket {
  prefix: string;
  parentPrefix: string | null;
  products: Map<string, ProductRecord>;
}

function splitWords(value: string): string[] {
  return value
    .split(/[\n\r،,;؛|]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseExcludedWords(value: string): Set<string> {
  return new Set(splitWords(value).map(normalizeKey).filter(Boolean));
}

function parseSynonyms(value: string): Map<string, SynonymEntry> {
  const synonyms = new Map<string, SynonymEntry>();
  for (const line of value.split(/[\n\r]+/)) {
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const label = line.slice(0, separator).trim();
    const canonicalKey = normalizeKey(label);
    if (!canonicalKey) continue;
    const entry = { key: canonicalKey, label };
    synonyms.set(canonicalKey, entry);
    for (const alias of splitWords(line.slice(separator + 1))) {
      const aliasKey = normalizeKey(alias);
      if (aliasKey) synonyms.set(aliasKey, entry);
    }
  }
  return synonyms;
}

function skuDigits(value: unknown): string {
  const normalized = String(value ?? "")
    .normalize("NFKC")
    .replace(/[٠-٩۰-۹]/g, (digit) => ARABIC_DIGITS[digit] ?? digit)
    .trim();
  // Accept numeric identifiers with harmless separators only; never infer a
  // category from the numeric fragment of an alphanumeric product code.
  if (!normalized || !/^[0-9\\s._/-]+$/.test(normalized)) return "";
  return normalized.replace(/[^0-9]/g, "");
}

function displayTerm(value: string): string {
  const cleaned = value.trim();
  if (!cleaned) return cleaned;
  if (/^[\u0600-\u06ff]+$/.test(cleaned) && !cleaned.startsWith("ال")) {
    return `ال${cleaned}`;
  }
  return cleaned;
}

function termsForName(
  name: unknown,
  excluded: ReadonlySet<string>,
  synonyms: ReadonlyMap<string, SynonymEntry>,
): TokenStat[] {
  const source = String(name ?? "").normalize("NFKC");
  const tokens = source.match(/[\p{L}\p{N}]+/gu) ?? [];
  const found = new Map<string, TokenStat>();
  for (const rawToken of tokens) {
    if (/[0-9٠-٩۰-۹]/.test(rawToken)) continue;
    const normalized = normalizeKey(rawToken);
    if (!normalized || normalized.length < 2 || excluded.has(normalized)) continue;
    const synonym = synonyms.get(normalized);
    const key = synonym?.key ?? normalized;
    if (excluded.has(key) || found.has(key)) continue;
    found.set(key, {
      key,
      term: synonym?.label ?? displayTerm(rawToken),
      count: 0,
      firstSeen: found.size,
    });
  }
  return [...found.values()];
}

function buildTopTerms(products: Iterable<ProductRecord>): TokenStat[] {
  const counts = new Map<string, TokenStat>();
  let encounter = 0;
  for (const product of products) {
    for (const term of product.terms) {
      const current = counts.get(term.key);
      if (current) current.count += 1;
      else counts.set(term.key, { ...term, count: 1, firstSeen: encounter++ });
    }
  }
  return [...counts.values()].sort(
    (left, right) => right.count - left.count || left.firstSeen - right.firstSeen,
  );
}

function suggestedName(products: Iterable<ProductRecord>): {
  name: string;
  topTerms: ProductCategoryTermCount[];
  fallback: ProductCategoryFallbackReason;
} {
  const list = [...products];
  const terms = buildTopTerms(list);
  const topTerms = terms.slice(0, 5).map(({ term, count }) => ({ term, count }));
  if (!terms.length) return { name: "غير مصنف", topTerms, fallback: "no_signal" };
  if (list.length === 1) {
    const first = [...list[0]!.terms].sort((a, b) => a.firstSeen - b.firstSeen)[0]!;
    return { name: first.term, topTerms, fallback: "single_item" };
  }
  const highest = terms[0]!.count;
  const tied = terms.filter((term) => term.count === highest);
  if (tied.length > 1) {
    const earliest = [...tied].sort((a, b) => a.firstSeen - b.firstSeen)[0]!;
    return { name: earliest.term, topTerms, fallback: "tie" };
  }
  return { name: terms[0]!.term, topTerms, fallback: null };
}

function categoryKey(
  level: ProductCategoryLevel,
  prefix: string,
  parentKey: string | null,
): string {
  return parentKey ? `${parentKey}/subcategory:${prefix}` : `${level}:${prefix}`;
}

function safeUniqueName(name: string, prefix: string, reserved: Set<string>): string {
  if (!reserved.has(normalizeKey(name))) {
    reserved.add(normalizeKey(name));
    return name;
  }
  const base = `${name} — ${prefix}`;
  let candidate = base;
  let suffix = 2;
  while (reserved.has(normalizeKey(candidate))) {
    candidate = `${base} (${suffix++})`;
  }
  reserved.add(normalizeKey(candidate));
  return candidate;
}

function matchExistingCategory(
  node: ProductCategorySuggestionNode,
  parentExistingId: string | null,
  existing: readonly ExistingProductCategory[],
  usedExistingIds: ReadonlySet<string>,
): ExistingProductCategory | undefined {
  const exactPath = existing.find((category) => category.sku_category_key === node.key);
  if (exactPath) {
    const parentMatches = node.parentKey
      ? !!parentExistingId && exactPath.parent_id === parentExistingId
      : exactPath.parent_id === null;
    if (!parentMatches || usedExistingIds.has(exactPath.id)) return undefined;
    return exactPath;
  }

  // A child cannot reuse a category until its actual parent has been resolved.
  if (node.parentKey && !parentExistingId) return undefined;

  return existing.find(
    (category) =>
      !usedExistingIds.has(category.id) &&
      (category.parent_id ?? null) === parentExistingId &&
      normalizeKey(category.name) === normalizeKey(node.suggestedName),
  );
}

function settingsErrors(settings: ProductCategoryInferenceSettings): string[] {
  const errors: string[] = [];
  const validLength = (value: number) => Number.isInteger(value) && value >= 1 && value <= 9;
  if (!settings.enabled || (!settings.groupEnabled && !settings.subcategoryEnabled)) return errors;
  if (settings.groupEnabled && !validLength(settings.groupPrefixLength)) {
    errors.push("طول بادئة المجموعة يجب أن يكون بين 1 و9 أرقام.");
  }
  if (settings.subcategoryEnabled && !validLength(settings.subcategoryPrefixLength)) {
    errors.push("طول بادئة التصنيف الفرعي يجب أن يكون بين 1 و9 أرقام.");
  }
  if (
    settings.groupEnabled &&
    settings.subcategoryEnabled &&
    settings.subcategoryPrefixLength <= settings.groupPrefixLength
  ) {
    errors.push("يجب أن تكون بادئة التصنيف الفرعي أطول من بادئة المجموعة.");
  }
  return errors;
}

export function buildProductCategoryPlan(
  rows: readonly Record<string, unknown>[],
  settings: ProductCategoryInferenceSettings = DEFAULT_PRODUCT_CATEGORY_SETTINGS,
  existingCategories: readonly ExistingProductCategory[] = [],
): ProductCategoryPlan {
  const errors = settingsErrors(settings);
  const enabled = settings.enabled && (settings.groupEnabled || settings.subcategoryEnabled);
  if (!enabled || errors.length) {
    return {
      enabled,
      settings: { ...settings },
      nodes: [],
      assignments: [],
      unassignedProducts: [],
      explicitCategoryRows: rows.filter((row) => String(row.category ?? "").trim()).length,
      rowsWithoutSku: 0,
      rowsWithoutMatchingPrefix: 0,
      unassignedRows: 0,
      errors,
    };
  }

  const planErrors = [...errors];
  const excluded = parseExcludedWords(settings.excludedWords);
  const synonyms = parseSynonyms(settings.synonyms);
  const candidates = rows.filter((row) => !String(row.category ?? "").trim());
  const uniqueProducts = new Map<string, ProductRecord>();
  const unassignedProducts: ProductCategoryUnassignedProduct[] = [];
  let rowsWithoutSku = 0;
  let rowsWithoutMatchingPrefix = 0;
  const minimumPrefixLength = settings.groupEnabled
    ? settings.groupPrefixLength
    : settings.subcategoryPrefixLength;
  for (const row of candidates) {
    const sku = String(row.sku ?? "").trim();
    const digits = skuDigits(sku);
    if (!sku) {
      rowsWithoutSku += 1;
      unassignedProducts.push({
        sku: null,
        name: String(row.name ?? "").trim(),
        reason: "missing_sku",
      });
      continue;
    }
    if (!digits) {
      rowsWithoutSku += 1;
      unassignedProducts.push({
        sku,
        name: String(row.name ?? "").trim(),
        reason: "invalid_sku",
      });
      continue;
    }
    if (digits.length < minimumPrefixLength) {
      rowsWithoutMatchingPrefix += 1;
      unassignedProducts.push({
        sku,
        name: String(row.name ?? "").trim(),
        reason: "short_sku",
      });
      continue;
    }
    if (uniqueProducts.has(sku)) continue;
    uniqueProducts.set(sku, {
      sku,
      digits,
      terms: termsForName(row.name, excluded, synonyms),
    });
  }

  const groups = new Map<string, Bucket>();
  const subcategories = new Map<string, Bucket>();
  const assignments = new Map<string, string>();

  for (const product of uniqueProducts.values()) {
    const groupPrefix = settings.groupEnabled
      ? product.digits.slice(0, settings.groupPrefixLength)
      : null;
    const subPrefix = settings.subcategoryEnabled
      ? product.digits.slice(0, settings.subcategoryPrefixLength)
      : null;
    const validGroup = !!groupPrefix && groupPrefix.length === settings.groupPrefixLength;
    const validSub = !!subPrefix && subPrefix.length === settings.subcategoryPrefixLength;

    let groupKey: string | null = null;
    if (settings.groupEnabled && validGroup) {
      groupKey = categoryKey("group", groupPrefix, null);
      let bucket = groups.get(groupPrefix);
      if (!bucket) {
        bucket = { prefix: groupPrefix, parentPrefix: null, products: new Map() };
        groups.set(groupPrefix, bucket);
      }
      bucket.products.set(product.sku, product);
    }

    if (settings.subcategoryEnabled && validSub) {
      const parentKey = settings.groupEnabled && validGroup ? groupKey : null;
      const key = categoryKey("subcategory", subPrefix, parentKey);
      let bucket = subcategories.get(key);
      if (!bucket) {
        bucket = {
          prefix: subPrefix,
          parentPrefix: parentKey ? groupPrefix : null,
          products: new Map(),
        };
        subcategories.set(key, bucket);
      }
      bucket.products.set(product.sku, product);
      assignments.set(product.sku, key);
    } else if (settings.groupEnabled && validGroup && groupKey) {
      assignments.set(product.sku, groupKey);
    } else {
      rowsWithoutMatchingPrefix += 1;
      unassignedProducts.push({
        sku: product.sku,
        name: "",
        reason: "short_sku",
      });
    }
  }

  const nodes: ProductCategorySuggestionNode[] = [];
  const nodeByKey = new Map<string, ProductCategorySuggestionNode>();
  const reservedNames = new Set(existingCategories.map((category) => normalizeKey(category.name)));
  const usedExistingIds = new Set<string>();
  for (const row of rows) {
    const explicitName = String(row.category ?? "").trim();
    if (explicitName) reservedNames.add(normalizeKey(explicitName));
  }
  const addNode = (
    level: ProductCategoryLevel,
    bucket: Bucket,
    parentKey: string | null,
  ): ProductCategorySuggestionNode => {
    const key = categoryKey(level, bucket.prefix, parentKey);
    const suggestion = suggestedName(bucket.products.values());
    const parentId = parentKey ? (nodeByKey.get(parentKey)?.existingId ?? null) : null;
    const provisional: ProductCategorySuggestionNode = {
      key,
      skuPrefix: bucket.prefix,
      level,
      parentKey,
      suggestedName: suggestion.name,
      name: suggestion.name,
      productCount: bucket.products.size,
      topTerms: suggestion.topTerms,
      fallbackReason: suggestion.fallback,
      nameEdited: false,
    };
    const exactPath = existingCategories.find(
      (category) => category.sku_category_key === provisional.key,
    );
    if (exactPath) {
      const parentMatches = parentKey
        ? !!parentId && exactPath.parent_id === parentId
        : exactPath.parent_id === null;
      if (!parentMatches) {
        planErrors.push(
          "التصنيف " +
            bucket.prefix +
            " موجود مسبقًا تحت مجموعة أب مختلفة؛ أوقفنا الاعتماد لحماية ربط الأصناف.",
        );
      }
    }
    const matched = matchExistingCategory(
      provisional,
      parentId,
      existingCategories,
      usedExistingIds,
    );
    if (matched) {
      usedExistingIds.add(matched.id);
      provisional.existingId = matched.id;
      provisional.existingName = matched.name;
      provisional.name = matched.name;
      reservedNames.add(normalizeKey(matched.name));
    } else {
      provisional.name = safeUniqueName(provisional.suggestedName, bucket.prefix, reservedNames);
    }
    nodes.push(provisional);
    nodeByKey.set(key, provisional);
    return provisional;
  };

  if (settings.groupEnabled) {
    for (const bucket of groups.values()) addNode("group", bucket, null);
  }
  for (const bucket of subcategories.values()) {
    const parentKey = bucket.parentPrefix ? categoryKey("group", bucket.parentPrefix, null) : null;
    addNode("subcategory", bucket, parentKey);
  }

  const explicitCategoryRows = rows.length - candidates.length;
  return {
    enabled,
    settings: { ...settings },
    nodes,
    assignments: [...assignments].map(([sku, nodeKey]) => ({ sku, nodeKey })),
    explicitCategoryRows,
    rowsWithoutSku,
    rowsWithoutMatchingPrefix,
    unassignedRows: unassignedProducts.length,
    unassignedProducts,
    errors: planErrors,
  };
}

export function validateProductCategoryPlan(
  plan: ProductCategoryPlan,
  rows: readonly Record<string, unknown>[],
): string[] {
  const errors = [...plan.errors];
  if (!plan.enabled) return errors;
  const byKey = new Map(plan.nodes.map((node) => [node.key, node]));
  if (byKey.size !== plan.nodes.length) errors.push("توجد رموز تصنيف مكررة في المعاينة.");
  const usedNames = new Set<string>();
  for (const node of plan.nodes) {
    if (!node.name.trim()) errors.push(`اسم التصنيف ${node.skuPrefix} فارغ.`);
    const normalizedName = normalizeKey(node.name);
    if (normalizedName && usedNames.has(normalizedName)) {
      errors.push(`اسم التصنيف «${node.name}» مستخدم أكثر من مرة؛ أضف رمز المجموعة أو عدّل الاسم.`);
    }
    if (normalizedName) usedNames.add(normalizedName);
    if (node.parentKey && !byKey.has(node.parentKey)) {
      errors.push(`المجموعة الأب غير موجودة للتصنيف ${node.skuPrefix}.`);
    }
    if (
      node.fallbackReason === "no_signal" &&
      !node.existingId &&
      (!node.nameEdited || normalizeKey(node.name) === normalizeKey("غير مصنف"))
    ) {
      errors.push(`راجع اسم التصنيف ${node.skuPrefix}؛ لم تُستخرج كلمة دالّة.`);
    }
  }
  const rowsWithoutExplicitCategory = new Set(
    rows
      .filter((row) => !String(row.category ?? "").trim())
      .map((row) => String(row.sku ?? "").trim())
      .filter(Boolean),
  );
  const seen = new Set<string>();
  for (const assignment of plan.assignments) {
    if (!rowsWithoutExplicitCategory.has(assignment.sku)) {
      errors.push(`الصنف ${assignment.sku} لم يعد ضمن صفوف الاستيراد دون تصنيف صريح.`);
    }
    const node = byKey.get(assignment.nodeKey);
    if (!node) {
      errors.push("رمز التصنيف غير موجود للصنف " + assignment.sku + ".");
      continue;
    }
    const digits = skuDigits(assignment.sku);
    if (!digits || !digits.startsWith(node.skuPrefix)) {
      errors.push(
        "رمز الصنف " +
          assignment.sku +
          " لا يطابق بادئة التصنيف " +
          node.skuPrefix +
          ".",
      );
    }
    if (node.parentKey) {
      const parent = byKey.get(node.parentKey);
      if (!parent || !digits.startsWith(parent.skuPrefix)) {
        errors.push("التصنيف الأب لا يطابق رقم الصنف " + assignment.sku + ".");
      }
    }
    if (seen.has(assignment.sku)) errors.push("الصنف " + assignment.sku + " مرتبط بأكثر من تصنيف.");
    seen.add(assignment.sku);
  }
  return [...new Set(errors)];
}

export function categoryIdentityKey(node: ProductCategorySuggestionNode): string {
  return node.key;
}
