import { createServerFn } from "@tanstack/react-start";
import { normalizePhone, phoneToEmail } from "@/lib/tiers";

/**
 * تهيئة المالك لمرة واحدة فقط.
 * لا يكفي رقم الهاتف وحده لمنح صلاحية المدير؛ يلزم رمز تهيئة سري مخزّن
 * في Vercel كمتغير خادمي OWNER_BOOTSTRAP_CODE، ولا يُرسل إلى المتصفح.
 */
const OWNER_PHONE = "777530851";

export class BootstrapError extends Error {
  status: number;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.name = "BootstrapError";
  }
}

async function verifyOwnerBootstrapCode(candidate: string): Promise<boolean> {
  const expected = process.env.OWNER_BOOTSTRAP_CODE ?? "";
  if (expected.length < 32 || candidate.length !== expected.length) return false;
  const { timingSafeEqual } = await import("node:crypto");
  return timingSafeEqual(Buffer.from(candidate, "utf8"), Buffer.from(expected, "utf8"));
}

/** حالة القفل — عند تعذّر التحقق نفشل مغلقاً ولا نعرض التهيئة كمتاحة. */
export const getOwnerBootstrapStatus = createServerFn({ method: "GET" }).handler(async () => {
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
    return { locked: true, error: "owner_service_not_configured" };
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.rpc("owner_bootstrap_status" as any);
  if (error) return { locked: true, error: "owner_status_unavailable" };
  return { locked: data === true };
});

export const createOwnerAdmin = createServerFn({ method: "POST" })
  .inputValidator(
    (input: { phone: string; password: string; full_name?: string; bootstrapCode: string }) => {
      const phone = normalizePhone(String(input?.phone ?? ""));
      const password = String(input?.password ?? "");
      const bootstrapCode = String(input?.bootstrapCode ?? "").trim();
      if (phone.length < 9) throw new BootstrapError(400, "phone_invalid");
      return { phone, password, full_name: String(input?.full_name ?? "").trim(), bootstrapCode };
    },
  )
  .handler(async ({ data }) => {
    // لا نسمح باختيار هاتف آخر، ولا نعتمد على الواجهة لإثبات هوية المالك.
    if (data.phone !== OWNER_PHONE) throw new BootstrapError(403, "owner_phone_not_authorized");
    if (!(await verifyOwnerBootstrapCode(data.bootstrapCode))) {
      throw new BootstrapError(403, "owner_bootstrap_code_invalid");
    }
    if (!process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()) {
      throw new BootstrapError(503, "owner_service_not_configured");
    }

    const { rejectWeakPassword, PASSWORD_RULE_MESSAGES } =
      await import("@/lib/security/temp-password");
    const reason = rejectWeakPassword(data.password, data.phone, data.full_name);
    if (reason) throw new BootstrapError(400, PASSWORD_RULE_MESSAGES[reason] ?? reason);
    if (data.password.length < 12) {
      throw new BootstrapError(400, "كلمة مرور المالك يجب ألا تقل عن 12 محرفًا");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: locked, error: statusErr } = await supabaseAdmin.rpc(
      "owner_bootstrap_status" as any,
    );
    if (statusErr) throw new BootstrapError(503, "owner_status_unavailable");
    if (locked === true) throw new BootstrapError(403, "owner_bootstrap_locked");

    // قفل ذري في قاعدة البيانات يمنع طلبين متزامنين من إنشاء مالكين.
    const { data: claim, error: claimErr } = await supabaseAdmin.rpc(
      "claim_owner_bootstrap" as any,
    );
    if (claimErr) throw new BootstrapError(500, "bootstrap_claim_failed");
    if (claim === "already_completed")
      throw new BootstrapError(409, "owner_bootstrap_already_completed");
    if (claim === "admin_exists") throw new BootstrapError(409, "admin_already_exists");
    if (claim !== "granted") throw new BootstrapError(403, "owner_bootstrap_denied");

    const email = phoneToEmail(data.phone);
    const fullName = data.full_name || "مالك النظام";

    try {
      // Claim the password inside the recoverable bootstrap transaction.
      // If the uniqueness guard fails, release the bootstrap claim as a failed attempt.
      const { claimPassword } = await import("@/lib/password-uniqueness.server");
      await claimPassword(
        data.password,
        data.phone,
        "كلمة المرور هذه مستخدمة بالفعل، يرجى اختيار كلمة مرور أخرى أكثر أماناً.",
      );

      let userId: string;
      const list = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 200 });
      if (list.error) throw new Error("auth_user_lookup_failed");
      const existing = list.data.users.find((u) => u.email === email);

      if (existing) {
        userId = existing.id;
        const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
          password: data.password,
          email_confirm: true,
          user_metadata: { full_name: fullName, phone: data.phone, tier: "wholesale_wholesale" },
        });
        if (error) throw new Error("auth_user_update_failed");
      } else {
        const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
          email,
          password: data.password,
          email_confirm: true,
          user_metadata: { full_name: fullName, phone: data.phone, tier: "wholesale_wholesale" },
        });
        if (error || !created.user) throw new Error("auth_user_create_failed");
        userId = created.user.id;
      }

      // ملف المالك ودوره إلزاميان؛ أي فشل يمنع إغلاق التهيئة كنجاح.
      // eslint-disable-next-line no-restricted-syntax -- idempotent single-owner profile write; bulk catalog writes still use the import engine.
      const { error: profileError } = await supabaseAdmin.from("profiles").upsert(
        {
          id: userId,
          full_name: fullName,
          phone: data.phone,
          tier: "wholesale_wholesale",
          is_active: true,
          is_approved: true,
        } as any,
        { onConflict: "id" },
      );
      if (profileError) throw new Error("owner_profile_write_failed");

      const { error: roleError } = await supabaseAdmin
        .from("user_roles")
        // eslint-disable-next-line no-restricted-syntax -- one role row for the single owner bootstrap transaction.
        .upsert({ user_id: userId, role: "admin" }, { onConflict: "user_id,role" });
      if (roleError) throw new Error("owner_role_write_failed");

      const { error: finishError } = await supabaseAdmin.rpc("finish_owner_bootstrap" as any, {
        _user_id: userId,
        _ok: true,
      });
      if (finishError) throw new Error("owner_bootstrap_finish_failed");

      return { ok: true, userId };
    } catch {
      // عند فشل أي خطوة لا نعلن نجاحاً، ونحرر القفل للمحاولة المصححة.
      await supabaseAdmin.rpc("finish_owner_bootstrap" as any, { _user_id: null, _ok: false });
      throw new BootstrapError(500, "owner_bootstrap_failed");
    }
  });
