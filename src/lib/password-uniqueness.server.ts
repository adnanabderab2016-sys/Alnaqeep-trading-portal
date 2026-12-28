/**
 * REQ-SEC-PASS-001 — منطق فرادة كلمة المرور (خادمي بحت).
 * لا تُخزَّن كلمة المرور مطلقاً؛ تُخزَّن بصمة HMAC-SHA256.
 *
 * البصمات الجديدة تستخدم مفتاحاً خادمياً عالي الإنتروبيا:
 * PASSWORD_FINGERPRINT_PEPPER (إن وُجد)، وإلا مفتاح Supabase الخادمي.
 * تُفحص أيضاً بصمة المفتاح القديم للصفوف القائمة فقط حتى لا تنكسر
 * حماية كلمات المرور التي سُجلت قبل تدوير المفتاح.
 */
export const PASSWORD_REUSED_CODE = "PASSWORD_REUSED";
const LEGACY_FINGERPRINT_PEPPER = "alamri-password-pepper";

function getCurrentFingerprintPepper(): string {
  const pepper =
    process.env["PASSWORD_FINGERPRINT_PEPPER"] ??
    process.env["SUPABASE_SERVICE_ROLE_KEY"] ??
    "";
  if (pepper.length < 32) {
    throw new Error("PASSWORD_FINGERPRINT_NOT_CONFIGURED");
  }
  return pepper;
}

async function hmacFingerprint(password: string, pepper: string): Promise<string> {
  const { createHmac } = await import("node:crypto");
  return createHmac("sha256", pepper)
    .update(password.normalize("NFKC"))
    .digest("hex");
}

/** بصمة جديدة بالمفتاح الخادمي الحالي، للاستخدام في الكتابة. */
export async function passwordFingerprint(password: string): Promise<string> {
  return hmacFingerprint(password, getCurrentFingerprintPepper());
}

/** بصمات المقارنة: الحالية + التوافقية القديمة للقراءة فقط. */
async function passwordFingerprintsForLookup(password: string): Promise<string[]> {
  const currentPepper = getCurrentFingerprintPepper();
  const current = await hmacFingerprint(password, currentPepper);
  const legacy = currentPepper === LEGACY_FINGERPRINT_PEPPER
    ? current
    : await hmacFingerprint(password, LEGACY_FINGERPRINT_PEPPER);
  return [...new Set([current, legacy])];
}

/** يرمي عند إعادة استخدام كلمة مرور مملوكة لمستخدم آخر. */
export async function claimPassword(
  password: string,
  subject: string,
  message: string,
): Promise<{ ok: true }> {
  const fingerprints = await passwordFingerprintsForLookup(password);
  const currentFingerprint = fingerprints[0]!;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const { data: existing, error: lookupError } = await supabaseAdmin
    .from("password_fingerprints")
    .select("fingerprint, subject")
    .in("fingerprint", fingerprints);

  if (lookupError) {
    throw new Error("PASSWORD_FINGERPRINT_CHECK_FAILED");
  }

  if ((existing ?? []).some((row) => row.subject !== subject)) {
    throw new Error(`${PASSWORD_REUSED_CODE}: ${message}`);
  }

  // uq(password_fingerprint) closes the read-then-write race between users.
  const { error: writeError } = await supabaseAdmin
    .from("password_fingerprints")
    .upsert(
      { fingerprint: currentFingerprint, subject },
      { onConflict: "subject" },
    );

  if (writeError?.code === "23505") {
    throw new Error(`${PASSWORD_REUSED_CODE}: ${message}`);
  }
  if (writeError) {
    throw new Error("PASSWORD_FINGERPRINT_WRITE_FAILED");
  }

  return { ok: true };
}
