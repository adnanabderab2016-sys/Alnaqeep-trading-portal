# بوابة النقيب التجارية

بوابة مستقلة لإدارة تجارة المواد الغذائية بالجملة: الأصناف والأسعار والعملاء والطلبات والمخزون والعمليات الإدارية.

المستودع الرسمي: `adnanabderab2016-sys/Alnaqeep-trading-portal`

## المتطلبات

- Node.js 22.x
- Bun (ملف القفل المعتمد هو `bun.lock`)
- مشروع Supabase مستقل مرتبط بإعداد `supabase/config.toml`

## الإعداد المحلي

```bash
git clone https://github.com/adnanabderab2016-sys/Alnaqeep-trading-portal.git
cd Alnaqeep-trading-portal
bun install --frozen-lockfile
cp .env.example .env.local
```

أكمل متغيرات البيئة المحلية في `.env.local` من إعدادات بيئة التطوير المصرح بها. لا تضع مفاتيح `service_role` في متغيرات `VITE_*` أو في ملفات Git.

## التشغيل والتحقق

```bash
bun run dev
bun run typecheck
bun run test
bun run build
```

أوامر إضافية:

```bash
bun run verify:config
bun run verify:independence
bun run verify:recovery-contract
bun run verify:admin-runtime-recovery
```

## Supabase والبيانات

- يحتوي `supabase/migrations/` على سجل تغييرات قاعدة البيانات.
- تُختبر الترحيلات محلياً أو على قاعدة اختبار منفصلة قبل اعتمادها.
- لا تُنفّذ ترحيلات أو كتابات مباشرة إلى قاعدة الإنتاج دون مراجعة توافق الترحيلات والنسخ الاحتياطية وخطة الاستعادة.
- لا تُستخدم بيانات أو أرصدة أو طلبات تجريبية في قاعدة المتجر الفعلية.

## النشر

يرتبط مشروع Vercel بهذا المستودع. تُستخدم معاينات الفروع للتحقق، ويجب أن يمر الإصدار على فحوص SHA المطابقة قبل ترقيته إلى Production.

## تطبيقات الهاتف

إعداد Capacitor المعتمد:

- Android / iOS App ID: `com.alnaqeep.portal`
- اسم التطبيق: `بوابة النقيب التجارية`

توقيع إصدارات الهاتف يتطلب مفتاحاً خاصاً محفوظاً خارج المستودع؛ لا ترفع ملفات keystore أو كلمات مرورها إلى Git.
