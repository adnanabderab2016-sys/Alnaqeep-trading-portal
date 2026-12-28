import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { createOwnerAdmin, getOwnerBootstrapStatus } from "@/lib/create-owner-admin.functions";
import { ShieldCheck, Lock } from "lucide-react";
import { generateTempPassword, rejectWeakPassword, PASSWORD_RULE_MESSAGES } from "@/lib/security/temp-password";

const OWNER_PHONE = "777530851";

export const Route = createFileRoute("/setup-owner")({
  head: () => ({
    meta: [
      { title: "إعداد المالك | بوابة النقيب" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: SetupOwner,
});

function SetupOwner() {
  const [msg, setMsg] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState<boolean | null>(null);
  const [fullName, setFullName] = useState("");
  const [bootstrapCode, setBootstrapCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  useEffect(() => {
    void (async () => {
      try {
        const s = await getOwnerBootstrapStatus();
        setLocked(s.locked);
        if (s.error) setMsg("خدمة تهيئة المالك غير جاهزة أو تعذّر التحقق منها.");
      } catch {
        setLocked(true);
        setMsg("تعذّر التحقق من حالة تهيئة المالك.");
      }
    })();
  }, []);

  const run = async () => {
    if (password !== confirm) return setMsg("كلمتا المرور غير متطابقتين.");
    if (password.length < 12) return setMsg("كلمة مرور المالك يجب ألا تقل عن 12 محرفًا.");
    const weak = rejectWeakPassword(password, OWNER_PHONE, fullName);
    if (weak) return setMsg(PASSWORD_RULE_MESSAGES[weak] ?? weak);
    if (!bootstrapCode.trim()) return setMsg("أدخل رمز تهيئة المالك لمرة واحدة.");
    setBusy(true);
    try {
      const r = await createOwnerAdmin({
        data: {
          phone: OWNER_PHONE,
          password,
          full_name: fullName,
          bootstrapCode: bootstrapCode.trim(),
        },
      });
      setMsg(`تم إنشاء حساب المالك وتعيين صلاحية المدير. معرف المستخدم: ${r.userId}`);
      setLocked(true);
    } catch (e: any) {
      const code = String(e?.message ?? "");
      const messages: Record<string, string> = {
        owner_bootstrap_code_invalid: "رمز تهيئة المالك غير صحيح.",
        owner_service_not_configured: "متغير خدمة Supabase غير جاهز على الخادم.",
        owner_bootstrap_locked: "تم إنشاء حساب المالك مسبقًا والتهيئة مقفلة.",
        owner_bootstrap_already_completed: "تم إنشاء حساب المالك مسبقًا والتهيئة مقفلة.",
        admin_already_exists: "يوجد مدير مسجل بالفعل.",
        owner_bootstrap_failed: "تعذر إكمال العملية؛ لم يتم اعتمادها كنجاح.",
      };
      setMsg(messages[code] ?? "تعذّر إنشاء حساب المالك. تحقق من الإعدادات وحاول مجددًا.");
      if (code.includes("locked") || code.includes("already")) setLocked(true);
    } finally {
      setBusy(false);
    }
  };

  if (locked === null || (locked && msg === "")) {
    return <div className="min-h-screen flex items-center justify-center text-muted-foreground">جارٍ التحقق...</div>;
  }

  if (locked) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6" dir="rtl">
        <div className="max-w-md w-full bg-card border rounded-2xl p-6 space-y-3 text-center">
          <div className="w-14 h-14 mx-auto rounded-full bg-muted flex items-center justify-center">
            <Lock className="w-7 h-7 text-muted-foreground" />
          </div>
          <h1 className="text-xl font-bold">إعداد المالك غير متاح</h1>
          <p className="text-sm text-muted-foreground">هذه العملية لا تعمل إلا مرة واحدة، وتتطلب الرقم المحدد ورمز التهيئة السري.</p>
          {msg && <p className="text-sm">{msg}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6" dir="rtl">
      <div className="max-w-md w-full bg-card border rounded-2xl p-6 space-y-4 text-center">
        <div className="w-14 h-14 mx-auto rounded-full bg-primary/10 flex items-center justify-center">
          <ShieldCheck className="w-7 h-7 text-primary" />
        </div>
        <h1 className="text-xl font-bold">إعداد حساب المالك</h1>
        <p className="text-sm text-muted-foreground">
          الحساب الأول للمالك المحدد بالرقم 777530851 فقط. يتطلب رمزاً خاصاً لمرة واحدة وكلمة مرور قوية.
          بعد إنشاء الحساب تُقفل التهيئة نهائياً.
        </p>
        <div className="space-y-2 text-right" dir="rtl">
          <input value={OWNER_PHONE} readOnly aria-label="رقم هاتف المالك" dir="ltr" className="w-full h-11 rounded-lg border bg-muted px-3 text-right" />
          <input placeholder="الاسم الكامل" value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full h-11 rounded-lg border bg-background px-3" />
          <input placeholder="رمز تهيئة المالك لمرة واحدة" type="password" autoComplete="off" value={bootstrapCode} onChange={(e) => setBootstrapCode(e.target.value)} className="w-full h-11 rounded-lg border bg-background px-3" />
          <div className="flex gap-2">
            <input placeholder="كلمة المرور (12 محرفًا فأكثر)" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="flex-1 h-11 rounded-lg border bg-background px-3" />
            <button type="button" onClick={() => { const p = generateTempPassword(18); setPassword(p); setConfirm(p); }} className="h-11 px-3 rounded-lg border text-sm font-semibold whitespace-nowrap">توليد قوية</button>
          </div>
          <input placeholder="تأكيد كلمة المرور" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className="w-full h-11 rounded-lg border bg-background px-3" />
        </div>
        <button onClick={run} disabled={busy} className="w-full h-11 rounded-lg bg-primary text-primary-foreground font-semibold disabled:opacity-60">
          {busy ? "..." : "إنشاء حساب المالك"}
        </button>
        {msg && <p className="text-sm">{msg}</p>}
      </div>
    </div>
  );
}
