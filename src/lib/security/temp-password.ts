/**
 * توليد كلمات مرور مؤقتة قوية وعشوائية لحسابات العملاء الجديدة.
 * يمنع نهائيًا استخدام رقم الهاتف أو بيانات شخصية أو اسم المتجر ككلمة مرور.
 */

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const SYMBOLS = "!@#$%*?";
const PROTECTED_BRAND_TOKENS = ["alnaqeep", "النقيب"];

/** كلمة مرور عشوائية قوية (افتراضيًا 14 محرفًا) عبر مولّد تشفيري. */
export function generateTempPassword(length = 14): string {
  if (!Number.isInteger(length) || length < 12 || length > 128) {
    throw new RangeError("temporary_password_length_must_be_between_12_and_128");
  }

  const pool = ALPHABET + SYMBOLS;
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) out += pool[bytes[i]! % pool.length];

  // Guarantee mixed character classes without relying on Math.random().
  const extra = new Uint32Array(2);
  crypto.getRandomValues(extra);
  out =
    ALPHABET[extra[0]! % 26]!.toUpperCase() +
    out.slice(1, -1) +
    SYMBOLS[extra[1]! % SYMBOLS.length]!;
  return out;
}

/** تُرجع سبب رفض كلمة المرور، أو null إذا كانت مقبولة. */
export function rejectWeakPassword(
  password: string,
  phone: string,
  name?: string | null,
): string | null {
  const p = (password || "").trim();
  if (p.length < 8) return "password_short";

  const digits = (phone || "").replace(/\\D/g, "");
  if (digits && (p.replace(/\\D/g, "") === digits || p.includes(digits) || digits.includes(p))) {
    return "password_is_phone";
  }

  const lowered = p.toLocaleLowerCase("en");
  const normalizedName = (name || "").trim().toLocaleLowerCase("en");
  if (
    (normalizedName.length >= 4 && lowered.includes(normalizedName)) ||
    PROTECTED_BRAND_TOKENS.some((token) => lowered.includes(token.toLocaleLowerCase("en")))
  ) {
    return "password_is_name";
  }

  const common = [
    "123456",
    "12345678",
    "password",
    "qwerty",
    "000000",
    "111111",
    "abc123",
    "123456789",
  ];
  if (common.some((candidate) => lowered === candidate || lowered.includes(candidate))) {
    return "password_too_common";
  }

  return null;
}

export const PASSWORD_RULE_MESSAGES: Record<string, string> = {
  password_short: "كلمة المرور يجب ألا تقل عن 8 محارف",
  password_is_phone: "لا يمكن استخدام رقم الهاتف (أو جزء منه) ككلمة مرور",
  password_is_name: "لا يمكن استخدام اسم العميل أو اسم المتجر ككلمة مرور",
  password_too_common: "كلمة المرور ضعيفة/شائعة — اختر كلمة أقوى",
};
