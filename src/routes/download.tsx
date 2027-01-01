import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ArrowDownToLine, CheckCircle2, Chrome, Smartphone } from "lucide-react";

export const Route = createFileRoute("/download")({
  head: () => ({
    meta: [
      { title: "تثبيت بوابة النقيب التجارية على Android" },
      { name: "robots", content: "noindex,nofollow" },
      {
        name: "description",
        content: "ثبّت بوابة النقيب التجارية على هاتف Android كتطبيق ويب آمن من المتصفح.",
      },
      { property: "og:title", content: "تثبيت بوابة النقيب التجارية" },
      {
        property: "og:description",
        content: "النسخة الإلكترونية من بوابة النقيب قابلة للتثبيت على الهاتف.",
      },
    ],
  }),
  component: DownloadPage,
});

function DownloadPage() {
  return (
    <main
      dir="rtl"
      className="min-h-screen bg-gradient-to-b from-background to-muted/40 px-4 py-10"
    >
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <header className="space-y-3 text-center">
          <img
            src="/icon-192.png"
            alt="شعار بوابة النقيب التجارية"
            className="mx-auto h-20 w-20 rounded-2xl shadow-lg"
            width={80}
            height={80}
          />
          <h1 className="text-2xl font-bold">بوابة النقيب التجارية</h1>
          <p className="text-sm text-muted-foreground">
            استخدم البوابة مباشرة أو ثبّتها على هاتفك كتطبيق من المتصفح.
          </p>
        </header>

        <Card className="border-primary/20 shadow-md">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base">
              <Smartphone className="h-5 w-5 text-primary" />
              تثبيت التطبيق على Android
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <ol className="space-y-3 text-sm">
              <li className="flex gap-3">
                <Chrome className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <span>افتح رابط البوابة باستخدام متصفح Google Chrome.</span>
              </li>
              <li className="flex gap-3">
                <ArrowDownToLine className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <span>
                  افتح قائمة المتصفح ⋮ واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».
                </span>
              </li>
              <li className="flex gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <span>أكد التثبيت؛ سيظهر رمز بوابة النقيب على شاشة هاتفك.</span>
              </li>
            </ol>
            <Link
              to="/auth"
              className="inline-flex h-12 w-full items-center justify-center rounded-md bg-primary px-4 font-bold text-primary-foreground transition-opacity hover:opacity-90"
            >
              فتح بوابة النقيب وتسجيل الدخول
            </Link>
          </CardContent>
        </Card>

        <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4 text-sm">
          <p className="font-semibold">تنبيه بخصوص ملف APK</p>
          <p className="mt-1 text-muted-foreground">
            لا يوجد حاليًا ملف Android موقّع منشور في المستودع. لذلك أوقفنا زر تنزيل APK بدل عرض
            رابط غير صالح أو تقديم ملف غير موثوق. نسخة الويب أعلاه هي المتاحة الآن.
          </p>
        </div>

        <p className="text-center text-xs text-muted-foreground">
          استخدم رابط Vercel الرسمي للبوابة، ولا تثبّت ملفات APK من مصادر غير معتمدة.
        </p>
      </div>
    </main>
  );
}
