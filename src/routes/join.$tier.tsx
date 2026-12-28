import { createFileRoute, Link, useNavigate, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { normalizePhone, phoneToEmail } from "@/lib/tiers";
import type { Tier } from "@/hooks/use-auth";
import { toast } from "sonner";
import { claimPasswordFingerprint } from "@/lib/password-uniqueness.functions";
import { createOwnerAdmin } from "@/lib/create-owner-admin.functions";

const VALID_TIERS: Tier[] = ["wholesale_wholesale", "wholesale", "retail"];
const OWNER_PHONE = "777530851";

export const Route = createFileRoute("/join/$tier")({
  head: () => ({ meta: [{ title: "تسجيل حساب جديد | بوابة النقيب" }] }),
  component: JoinPage,
});

function JoinPage() {
  const { tier } = useParams({ from: "/join/$tier" });
  const nav = useNavigate();
  const [fullName, setFullName] = useState("");
  const [shopName, setShopName] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [ownerBootstrapCode, setOwnerBootstrapCode] = useState("");
  const [busy, setBusy] = useState(false);

  const isValid = VALID_TIERS.includes(tier as Tier);
  const isOwnerEnrollment = normalizePhone(phone) === OWNER_PHONE;

  useEffect(() => {
    if (!isValid) toast.error("رابط الدعوة غير صالح");
  }, [isValid]);

  if (!isValid) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" dir="rtl">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold">رابط دعوة غير صالح</h1>
          <p className="text-muted-foreground mt-2">تواصل مع الإدارة للحصول على رابط تسجيل صحيح.</p>
          <Link to="/auth" className="mt-4 inline-block text-primary hover:underline">تسجيل الدخول</Link>
        </div>
      </div>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const p = normalizePhone(phone);
    if (!fullName.trim()) return toast.error("أدخل الاسم");
    if (p.length < 7) return toast.error("رقم هاتف غير صالح");
    if (password.length < (isOwnerEnrollment ? 12 : 6)) {
      return toast.error(isOwnerEnrollment ? "كلمة مرور المالك لا تقل عن 12 محرفًا" : "كلمة المرور 6 أحرف على الأقل");
    }

    setBusy(true);
    if (isOwnerEnrollment) {
      if (!ownerBootstrapCode.trim()) {
        setBusy(false);
        return toast.error("أدخل رمز تهيئة المالك لمرة واحدة");
      }
      try {
        const owner = await createOwnerAdmin({
          data: {
            phone: p,
            password,
            full_name: fullName.trim(),
            bootstrapCode: ownerBootstrapCode.trim(),
          },
        });
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: phoneToEmail(p),
          password,
        });
        if (signInError) {
          toast.success("تم إنشاء حساب المالك وتعيين صلاحية المدير. سجّل الدخول من صفحة الدخول.");
          nav({ to: "/auth", replace: true });
          return;
        }
        toast.success("تم إنشاء حساب المالك وتعيين صلاحية المدير بنجاح");
        nav({ to: "/admin", replace: true });
      } catch (err: any) {
        const code = String(err?.message ?? "");
        const messages: Record<string, string> = {
          owner_phone_not_authorized: "رقم المالك غير مصرح به.",
          owner_bootstrap_code_invalid: "رمز تهيئة المالك غير صحيح.",
          owner_bootstrap_locked: "تم إنشاء حساب المالك مسبقًا والتهيئة مقفلة.",
          owner_bootstrap_already_completed: "تم إنشاء حساب المالك مسبقًا والتهيئة مقفلة.",
          owner_service_not_configured: "لم تكتمل إعدادات الخدمة الآمنة بعد.",
          owner_status_unavailable: "تعذّر التحقق من حالة تهيئة المالك.",
          admin_already_exists: "يوجد مدير مسجل بالفعل؛ لا يمكن إنشاء مالك أول آخر.",
          password_reused: "كلمة المرور مستخدمة سابقًا. اختر كلمة مرور جديدة.",
          owner_bootstrap_failed: "تعذر إكمال تهيئة المالك. لم يتم اعتماد العملية كنجاح.",
        };
        toast.error(messages[code] ?? "تعذّر إنشاء حساب المالك؛ تحقق من البيانات والإعدادات.");
      } finally {
        setBusy(false);
      }
      return;
    }

    try {
      // REQ-SEC-PASS-001 — التحقق الخادمي من عدم تكرار كلمة المرور قبل إنشاء الحساب.
      await claimPasswordFingerprint({ data: { password, subject: p } });
    } catch (err: any) {
      setBusy(false);
      const msg = String(err?.message ?? "");
      return toast.error(msg.includes("PASSWORD_REUSED") ? "كلمة المرور هذه مستخدمة بالفعل، يرجى اختيار كلمة مرور أخرى أكثر أماناً." : "تعذّر التحقق من كلمة المرور");
    }
    const { error } = await supabase.auth.signUp({
      email: phoneToEmail(p),
      password,
      options: {
        data: { full_name: fullName.trim(), shop_name: shopName.trim() || null, phone: p, tier },
        emailRedirectTo: `${window.location.origin}/shop`,
      },
    });
    setBusy(false);
    if (error) {
      if (error.message.toLowerCase().includes("registered")) return toast.error("رقم الهاتف مسجل سابقاً");
      return toast.error(error.message);
    }
    toast.success("تم إنشاء الحساب");
    nav({ to: "/shop", replace: true });
  };

  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-b from-secondary to-background" dir="rtl">
      <div className="bg-hero-gradient text-primary-foreground py-12 px-6 shadow-soft">
        <div className="max-w-md mx-auto text-center">
          <h1 className="text-2xl font-extrabold">إنشاء حساب جديد</h1>
          <p className="mt-2 text-sm opacity-90">بوابة النقيب لتجارة المواد الغذائية</p>
          {isOwnerEnrollment && (
            <p className="mt-3 text-xs rounded-lg bg-white/10 p-2">
              هذا رقم المالك المحدد. يتطلب إنشاء حساب المدير رمز تهيئة خاصًا لمرة واحدة وكلمة مرور قوية.
            </p>
          )}
        </div>
      </div>
      <div className="flex-1 flex items-start justify-center px-4 -mt-6">
        <div className="w-full max-w-md bg-card rounded-2xl shadow-card p-6 border">
          <form onSubmit={submit} className="space-y-4">
            <Field label="الاسم الكامل" value={fullName} onChange={setFullName} />
            <Field label="اسم المحل (اختياري)" value={shopName} onChange={setShopName} />
            <Field label="رقم الهاتف" value={phone} onChange={setPhone} type="tel" dir="ltr" placeholder="704229518" />
            {isOwnerEnrollment && (
              <Field
                label="رمز تهيئة المالك لمرة واحدة"
                value={ownerBootstrapCode}
                onChange={setOwnerBootstrapCode}
                type="password"
                dir="ltr"
                placeholder="أدخل الرمز الذي استلمته"
              />
            )}
            <Field label="كلمة المرور" value={password} onChange={setPassword} type="password" />
            {isOwnerEnrollment && <p className="text-xs text-muted-foreground">كلمة مرور المالك يجب ألا تقل عن 12 محرفًا وألا تتضمن رقم الهاتف أو الاسم.</p>}
            <button disabled={busy} className="w-full h-11 rounded-lg bg-primary text-primary-foreground font-semibold hover:bg-primary/90 disabled:opacity-60">
              {busy ? "..." : isOwnerEnrollment ? "إنشاء حساب المالك" : "إنشاء الحساب"}
            </button>
          </form>
          <div className="mt-4 text-sm text-muted-foreground text-center">
            لديك حساب؟ <Link to="/auth" className="text-primary font-semibold hover:underline">تسجيل الدخول</Link>
          </div>
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, onChange, type = "text", dir, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; dir?: string; placeholder?: string;
}) {
  return (
    <div>
      <label className="text-sm font-medium">{label}</label>
      <input
        type={type} dir={dir as any} placeholder={placeholder}
        value={value} onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full h-11 rounded-lg border border-input bg-background px-3 focus:outline-none focus:ring-2 focus:ring-ring"
      />
    </div>
  );
}
