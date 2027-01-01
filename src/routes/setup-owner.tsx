import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/setup-owner")({
  head: () => ({
    meta: [
      { title: "إعداد المالك | بوابة النقيب" },
      { name: "robots", content: "noindex,nofollow" },
    ],
  }),
  component: SetupOwnerClosed,
});

function SetupOwnerClosed() {
  return (
    <main className="min-h-screen flex items-center justify-center p-6" dir="rtl">
      <section className="max-w-md w-full rounded-2xl border bg-card p-6 text-center space-y-3">
        <h1 className="text-xl font-bold">تهيئة المالك مغلقة</h1>
        <p className="text-sm text-muted-foreground leading-relaxed">
          تم إنشاء حساب المالك وإغلاق التهيئة لمرة واحدة. لا تُستخدم هذه الصفحة لإنشاء حسابات أو
          تغيير كلمات المرور.
        </p>
        <Link
          to="/auth"
          className="inline-flex h-11 items-center justify-center rounded-lg bg-primary px-5 font-semibold text-primary-foreground"
        >
          الانتقال إلى تسجيل الدخول
        </Link>
      </section>
    </main>
  );
}
