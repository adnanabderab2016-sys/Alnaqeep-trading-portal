# ACTIVE HANDOFF — بوابة النقيب التجارية

آخر تحديث: 2027-01-01  
المستودع الوحيد: `adnanabderab2016-sys/Alnaqeep-trading-portal`  
فرع التنفيذ: `security/supabase-definer-execution`  
طلب الدمج: [PR #2](https://github.com/adnanabderab2016-sys/Alnaqeep-trading-portal/pull/2) — OPEN / NOT MERGED  
`main`: `a24c3cc40fad3294493e8d7d8748d45c500ee3a4` — لا تغييرات عليه.  
آخر رأس كود اجتاز CI وPostgreSQL 17: `54a8df7e76c6bb88806107ae0de9150736073069`. آخر commit توثيقي على الفرع: راجع رأس GitHub الحالي.

## قواعد التنفيذ

- لا تعمل على Nasr1 ولا أي مستودع آخر.
- لا تدمج إلى `main`، ولا تنشر Production، ولا تغيّر نطاقاً، ولا تكتب إلى قاعدة Supabase الحية دون تصريح واختبارات معزولة.
- الميزانية صفر: لا ترقية Vercel ولا أي خدمة مدفوعة. لا تضع أسراراً في Git أو ملفات الواجهة.
- لا تستخدم `alamri.app`؛ ليس نطاق المستخدم. النطاق المؤقت المجاني الملحق بالمشروع هو `alnaqeep-trading-portal.vercel.app`، لكن `live=false` حالياً ولا تُعامل المعاينات القديمة كإصدار إنتاجي.
- اربط كل نتيجة CI بـSHA واحد. `IN_PROGRESS` و`SKIPPED` و`BLOCKED` ليست نجاحاً.
- لا تدخل منتجات أو أسعاراً أو أرصدة أو طلبات وهمية. المخزون المجهول لا يساوي صفراً، و`التكلفة الأولية` ليست سعر بيع.
- لا تستخدم كلمة مرور المالك في معاينة قبل معالجة تحذير Chrome والتحقق من سلامة النطاق. لا تطلب من المستخدم تجاوز تحذير Safe Browsing.

## حالة التطبيق والبنية

- Vercel project: `alnaqeep-trading-portal`، الفريق `aghbari-technologies1`، `live=false`.
- النطاق المجاني المرفق: `alnaqeep-trading-portal.vercel.app`. أحدث محاولات البناء على الخطة المجانية واجهت `build-rate-limit`؛ لا ترقِّ الخطة.
- Supabase project: `imrxuwvmgnzbavpdwaty`، PostgreSQL 17.12، ACTIVE_HEALTHY. سجلات البيئة تصنفها `prod`؛ لذلك لم تُطبّق الترحيلات الجديدة ولا تُنفّذ عليها كتابات إدارية.
- آخر قراءة مباشرة بتاريخ 2027-01-01: products=537، categories=0، product_prices=320، price_change_log=308، orders=0، stock_known products=0. لا توجد فئات أو طلبات تجارية بعد. لا تحذف أو تعدّل السجلات القائمة دون إجراء معتمد.

## حادثة استيراد ملف الأصناف

الملف `الاصناف .xlsx`، بصمة SHA-256:
`4cebb42d5cbd08cf2f9df8009a81dc75bcf0f5645861930a441a266591af9ef6`.

المحتوى: 639 صفاً، 13 عموداً، 534 كود صنف فريداً، و105 صفوف مكررة داخل الملف. الأعمدة لا تحتوي رصيد مخزون أو أسعار بيع للفئات الثلاث؛ ولا يجوز تفسير `التكلفة الأولية` كسعر بيع.

المحاولة السابقة:
- المهمة `5a5fad4e-6a3b-41ed-baa6-9e660aa90de3`: مكتملة، 534 مقروءة، 0 إضافة، 0 تحديث، 534 فشل. السبب المسجل: `there is no parameter $1`.
- المهمة `03efc447-c86b-4ee3-b0b9-f72ff00d36e1`: ما زالت `running` في آخر قراءة، 534 مقروءة، 0 إضافة/تحديث، cursor=0. قفل `products` ما زال مرتبطاً بها. لا تبدأ استيراداً ثانياً ولا تمسح القفل مباشرة.
- أُبلغ المستخدم أن يستخدم «إلغاء آمن» مرة واحدة من نفس شاشة المهمة إن كانت ما زالت مفتوحة؛ وإلا تُعالج المهمة العالقة عبر مسار إداري مدقق بعد التحقق، لا بحذف سجل القفل يدوياً.

## تغييرات المصدر التي أُعدت

ترحيلات جديدة على فرع المراجعة، لم تُطبّق على قاعدة البيانات:
1. `20261230011100_fix_import_upsert_parameter_binding.sql`: تمرير صفوف JSON إلى SQL الديناميكي عبر `EXECUTE ... USING _rows`، مع الحفاظ على حواجز المؤسسة وقائمة الجداول.
2. `20261230011200_add_product_stock_known.sql`: إضافة `products.stock_known` بقيمة افتراضية false؛ false تعني غير معروف، لا صفر. لا backfill مفترض.
3. `20261230011300_require_known_stock_for_orders.sql`: رفض إنشاء الطلب عند غياب المخزون الموثوق أو سعر فئة العميل، ومنع خصم المخزون غير المعروف.
4. `20261230011400_harden_verified_onyx_stock_sync.sql`: عدم تحويل كميات Onyx المفقودة إلى صفر؛ عدم اعتماد SKU إلا إذا كانت كميات اللقطات الأخيرة لكل المخازن مكتملة؛ وتعيين `stock_known=true` عند تطبيق كمية موثوقة.

تغييرات التطبيق:
- فشل سريع لأخطاء SQL العامة بدلاً من تقسيم الدفعة إلى مئات المحاولات الفردية؛ عزل الصفوف محصور بأخطاء القيود/البيانات.
- استيراد الأصناف الجديدة يكتبها كمسودات مخفية أولاً؛ لا تُنشر إلا بعد قراءة أسعار الفئات الثلاث الموجبة والمخزون الموثوق من قاعدة البيانات. الأصناف القائمة تحتفظ بحالتها عند غياب أعمدة من الملف.
- إضافة `stock_known` في أنواع قاعدة البيانات وواجهات الإدارة والمتجر؛ لا تظهر الأصناف ذات المخزون المجهول للعملاء، ولا يسمح مسار الطلب/الخصم بذلك في SQL المصدر.
- إضافة حارس في استيراد `ai_stock_snapshot` يرفض الكميات المفقودة/غير الرقمية، وجعل قالب مخزون المستودعات يتطلب كمية. معاينة Onyx تعرض الكمية `null` على أنها «غير محدد» لا صفر.
- نقل عمليات Transactional Outbox الحساسة إلى Server Functions تتحقق من المستخدم والموظف، مع بقاء `service_role` في ملف خادمي فقط.
- إضافة اختبارات للربط الديناميكي، فشل الاستيراد السريع، حدود Outbox، مسودات الأصناف، حواجز الطلب، ومزامنة المخزون والتراجع عنها.
- Rollback لمزامنة Onyx يعيد `stock_known` السابق؛ اللقطات القديمة التي لا تحمل هذه القيمة تُستعاد كـunknown. تصدير معاينة Onyx يوضح «غير محدد» وسبب عدم المزامنة بدلاً من إظهار صفر.

## الاختبارات والنشر

- كان CI على SHA `7bb647942ff6c1e907042c02f40bec04f4204b6c` ناجحاً في TypeScript، الاختبارات، الفحص المركّز، وBuild؛ لكن Lint الكامل فشل بسبب دين قديم واسع: 8,139 مخالفة (8,110 errors / 29 warnings).
- فشل اختبار واحد لاحقاً على SHA `789d2a6334521fb1fccf0c68f78ac72b25a2a8b5` بسبب fixture غير متطابق في اختبار دفعة مختلطة. تم تصحيح fixture وإضافة اختبارات مزامنة المخزون؛ لا تنقل نجاح SHA سابق إلى الكود الحالي.
- أحدث كود رأس قبل تحديث هذه المذكرة: `496e9f7ce715a0b25469e3084e926096e4fc1822`. CI run `52655371601` كان pending على هذا SHA عند آخر قراءة؛ لا تسجل نجاحاً حتى اكتماله على الرأس نفسه.
- أحدث Vercel check على رأس الكود فشل بسبب `build-rate-limit`. آخر Preview READY معروف مرتبط بـSHA أقدم `cd33cc00add672f311984c02a6a9a1dc721c3d4a` و`target=null`؛ مشروع Vercel ما زال `live=false` ولا توجد Production deployment نشطة.

## موانع الإطلاق المتبقية

- إلغاء/إغلاق مهمة الاستيراد القديمة وتحرير القفل عبر المسار الآمن.
- تطبيق الترحيلات واختبارها على قاعدة اختبار منفصلة أولاً؛ لم تُطبق على قاعدة الإنتاج.
- إدخال واستعادة بيانات المتجر الأصلية والتحقق من المخزون وأسعار البيع الفعلية للفئات الثلاث.
- إثبات عزل مؤسستين A/B وصلاحيات المنع قبل/بعد.
- Recovery Drill فعلي إلى قاعدة منفصلة قابلة للإتلاف، مع نسخة مشفرة والتحقق من الاستعادة.
- مراجعة تحذيرات SECURITY DEFINER البالغ عددها 46 بحسب وظيفة كل دالة؛ لا تسحب الصلاحيات جماعياً. تفعيل Leaked Password Protection ما زال مطلوباً.
- اختبار متصفح موثق للمالك/الإدارة/العميل والسلة وإتمام الطلب بعد حل تحذير Chrome.
- فحص Lint الكامل، ثم CI على SHA واحد، ثم إعادة بناء Preview على الخطة المجانية إن توفر حد البناء. لا Production قبل كل البوابات.
- لم تُتحقق مصادقة SMS/OTP للهاتف، ولم يُربط Onyx الحي، ولم ينفذ نشر Production أو ربط نطاق مملوك.

## ملفات التسليم ومصادر الحالة

- هذا الملف هو نقطة الاستئناف الوحيدة: `docs/execution/ACTIVE_HANDOFF.md`.
- Checkpoint الفني المملوك لهذا الدور: `docs/checkpoints/security-supabase-definer-execution.md`.
- مصفوفة القبول المطلوبة `docs/bolt-source-reconciliation/REMAINING_SCREEN_ACCEPTANCE_MATRIX_2026-10-22.csv` غير موجودة في الفرع حتى هذا التحديث؛ لا تُعامل أي شاشة كأنها مقبولة دون أدلة.
- قبل العمل التالي: اقرأ هذا الملف و`AGENTS.md` وCheckpoint، ثم افحص PR #2 ورأس الفرع والـCI المرتبط به. لا تكرر فحوصاً مقبولة على SHA أقدم دون سبب.

## الخطوات التالية بالترتيب

1. إغلاق مهمة الاستيراد العالقة بأمان وإثبات تحرير قفل `products` دون كتابة بيانات.
2. إنشاء بيئة PostgreSQL اختبارية منفصلة، ثم تطبيق الترحيلات الأربعة وتشغيل اختبارات SQL/RLS/الاستيراد/الطلبات/المخزون عليها.
3. إعادة التحقق من CI وVercel Preview على SHA واحد نهائي.
4. استعادة بيانات المتجر الأصلية؛ لا نشر لمنتج حتى تكون بيانات المخزون وأسعار العملاء مؤكدة.
5. تنفيذ عزل المؤسسة، Recovery Drill، وقبول رحلة المتصفح، ثم مراجعة P1/P2/P3.
6. إبقاء PR #2 مفتوحاً و`main` وProduction دون تغيير حتى إغلاق جميع الموانع.


## Import cancellation repair — 2026-12-30

- Source head before this patch: `bb26e009c10ac1917d1b3734f08741442456552b`; branch-only change, no main merge or Production deploy.
- Incident job `03efc447-c86b-4ee3-b0b9-f72ff00d36e1`: 534 rows read, 0 inserted, 0 updated, cursor=0; its `products` lock remains present.
- The old log-screen cancel handler updated `import_jobs` directly without releasing the lock or writing an audit event.
- Added `import_cancel_stale_empty_job`: checks authenticated import administrator and tenant, locks the job row, refuses tasks updated in the last 15 minutes or with any committed inserts/updates/cursor progress, marks cancelled, releases only the matching lock, and writes an audit event in one transaction.
- Updated import logs UI to call the RPC and surface errors/results; added generated RPC typing and regression tests.
- Migration `20261230011500_cancel_stale_empty_import_jobs.sql` is source-only and NOT applied to Supabase. No database write/lock changes were made. The stale task remains until isolated DB validation and approved release.
- CI on prior head `bb26e009c10ac1917d1b3734f08741442456552b`: TypeScript/291 tests/Build passed; full lint (8,140) and focused lint (297 Prettier) failed. No result is claimed for this new SHA.

## معاينة مجانية والتحقق العام — 2026-12-30

- Vercel deployment `dpl_49mTNeG42rXu4jw3ceFJKLQ3zcz9` READY على SHA `e6f0601d1dc4957c6c8cf1f751428626845ec29f` (المصدر البرمجي الذي يتضمن آخر إصلاحات هذه الجولة؛ هذا commit توثيقي فوقه). `target=null` أي Preview، وليس Production.
- رابط المعاينة: `https://alnaqeep-trading-portal-gfpoc4ijw-aghbari-technologies1.vercel.app`.
- النطاق المجاني `alnaqeep-trading-portal.vercel.app` موجود وموثّق Verified ضمن المشروع، لكن `live=false` ولا يُعتبر عنوان Production منشوراً.
- تحقق HTTP للمسارات العامة لم يكتمل في هذه الجلسة: بيئة التنفيذ لم تستطع حل DNS لمضيف Vercel (`curl: Could not resolve host`). لا تسجّل HTTP 200 أو قبول متصفح دون فحص فعلي لاحق.
- GitHub Actions run `52657050630` على docs HEAD `bb26e009c10ac1917d1b3734f08741442456552b` بقي PENDING ولم يُنشئ Job عند آخر قراءة. لا توجد نتيجة CI نهائية على HEAD الوثائقي؛ آخر كود SHA يبقى `c6b5ee37d3d3205a923b84b537a1175ef11b0cb3`.

 
## Atomic import cancellation race fix — 2026-12-30

- Latest base PR head: `ac7ff378226a390f327db008f11a44aa5f689d7c`; this source patch remains on the review branch.
- Updated the import UPSERT migration so every authenticated chunk locks the owning `import_jobs` row, verifies the table lock belongs to the caller, and refuses to write after cancellation.
- The same UPSERT transaction now commits inserted/updated counters and a nonzero progress marker before releasing the job-row lock. The cancellation RPC locks that same row; therefore an in-flight chunk completes and becomes non-cancellable, or cancellation commits first and a later chunk is rejected. This closes the old gap between chunk commit and the browser's subsequent progress update.
- Added regression coverage for the serialization and atomic progress behavior. The test is included in CI focused checks.
- These are migration/source changes only. No live Supabase migration, lock cleanup, or business-data write was executed. CI and isolated PostgreSQL validation remain required.


## Safe import recovery — PostgreSQL 17 proof and CI — 2026-12-30

- Application source head: `8527a1a2304c0e1f1c8bd2bc62efee5060bc19b9`; PR #2 remains OPEN / NOT MERGED; base `main` remains `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`.
- Added migrations `20261230011500_cancel_stale_empty_import_jobs.sql` and `20261230011600_serialize_import_chunk_with_cancel.sql`, a safe cancellation RPC, an import-log UI RPC call, typed RPC contract, and regression tests. Cancellation requires an idle 15-minute job, zero counters/cursor, and verifies snapshot keys have not already been committed. It releases only the exact job/table/organization lock and records audit in the same transaction.
- Import UPSERT now locks the owning job row and commits row counters/progress atomically with the data mutation. The cancel RPC locks that same row, eliminating the browser-update race; post-cancel writes fail.
- PostgreSQL 17.12 disposable CI proof passed on SHA `0c1125dd6c8250176ff678b688118a765882ee31`, run `52658746493`; it applied the SQL migrations, passed a real chunk-vs-cancel race, zero-write cancel, exact lock release, audit row, post-cancel denial and tenant boundary. Run `52658989257` repeats the same database-only checks against source SHA `8527a1a` and was still running at this checkpoint. The database migration/test files are unchanged between these two source SHAs; `8527a1a` only corrects Prettier in the outbox server module.
- GitHub CI run `52658989283` on `8527a1a`: config/independence, recovery/admin contracts, and TypeScript passed; unit/integration tests passed; repository-wide lint and focused lint/build were pending at checkpoint time. The previous CI on `0c1125d` failed because repository-wide lint reported 8,114 issues (8,085 errors / 29 warnings) and focused lint found one Prettier wrapping issue in `src/lib/platform/outbox.server.ts`; that single focused issue was fixed in `8527a1a`. Do not call full lint passed until the final run reports it.
- Live Supabase project `imrxuwvmgnzbavpdwaty` remains untouched: migrations 115/116 and 111–114 are not applied. Import task `03efc447-c86b-4ee3-b0b9-f72ff00d36e1` still reads 534, inserted/updated/failed=0, cursor=0, lock=`products`, snapshots=1. Latest counts: products=1, categories=0, product_prices=0, orders=0. No new business data or price/stock was inserted.
- Do not retry the workbook yet. The file lacks verified on-hand stock and customer sale prices for all required tiers. No Production deploy, PR merge, paid-plan change, or custom-domain action was performed.


## Final verification result for import recovery — 2026-12-30

- Tested application/source SHA: `8527a1a2304c0e1f1c8bd2bc62efee5060bc19b9`.
- PostgreSQL 17.12 disposable integration run `52658989257`: **SUCCESS** — migrations applied; chunk-vs-cancel race; zero-write cancellation; snapshot guard against legacy committed rows; matching lock release; audit record; post-cancel write rejection; tenant boundary; disposable DB cleanup.
- GitHub CI run `52658989283` on the same source SHA: configuration/independence **PASS**; recovery/admin contracts **PASS**; TypeScript **PASS**; unit/integration tests **PASS**; focused lint for new safety modules **PASS**; Build **PASS**. Repository-wide lint **FAIL** remains due legacy repository debt (the check is retained and not suppressed). Therefore full CI is not a green release gate.
- The latest PR head after this checkpoint append may be documentation-only; the exact verified application code SHA remains `8527a1a`. PR #2 stays OPEN / NOT MERGED; `main` unchanged.
- Live Supabase state is unchanged: migrations 111–116 have not been applied. Job `03efc447-c86b-4ee3-b0b9-f72ff00d36e1` remains running with 534 read, zero inserts/updates/failures, cursor 0, and its products lock. The new safe cancellation cannot take effect until approved migrations are applied. Do not manually delete the lock or retry the workbook.
- No production deployment, database write, real catalog import, pricing/stock invention, paid upgrade, or custom-domain change was performed.


## Security patch and free Preview verification — 2026-12-30

- Vercel Preview deployment: `dpl_J2EdRHBgMeGSDWKu7jpm8gmXSfw3`, READY, target=preview, exact application SHA `8527a1a2304c0e1f1c8bd2bc62efee5060bc19b9`. URL: `https://alnaqeep-trading-portal-ets59as5w-aghbari-technologies1.vercel.app`.
- Read-only Vercel fetch returned HTTP 200 for `/`, `/auth`, `/admin`, `/admin/data-center`, and `/shop`. Runtime log query for this Preview (last 30 minutes) returned no error/fatal entries. This is route SSR/response verification only; authenticated login, role denial, checkout and human browser acceptance remain unverified.
- Stable project alias `alnaqeep-trading-portal.vercel.app` still maps to an older Preview deployment `dpl_7KKKmo4ptBKg5v1ZgVPGhoFGDVtm`; it was deliberately not reassigned because the new Preview has not passed authenticated browser acceptance. Give the user the exact Preview URL above for review.
- Vercel's older Production-target deployment `dpl_2BaT2tTEA12ASTRiamWbSLUs5SRm` is ERROR and NOT live; project `live=false`. It was built from older main commit `c7aef0adf46122e6e56fdf03186322abde7a2940`, which resolved `@tanstack/react-start@1.168.26` and `@tanstack/start-server-core@1.169.15`, and Vercel blocked it due to CVE-2026-102989. The current main/base `a24c3cc40fad3294493e8d7d8748d45c500ee3a4` and Preview source `8527a1a` already declare and lock the patched `@tanstack/react-start@1.168.60` and `@tanstack/start-server-core@1.169.39`; no further package-version edit is required for this advisory.
- Official advisory: CVE-2026-102989 affects `@tanstack/react-start` versions `>=1.143.12 <1.168.60` and `@tanstack/start-server-core` versions `>=1.143.12 <1.169.39`. Do not bypass Vercel's block with `DANGEROUSLY_DEPLOY_VULNERABLE_TANSTACK_START_XSS`; the production error is from an older commit, not the current safe Preview.
- No Production promotion, stable alias reassignment, database migration, production business-data write, paid-plan upgrade, or custom-domain action was taken.


## Onyx unknown-stock zero-default closure — 2026-12-30

- Found a separate Onyx current-stock parser path outside the unified import service: it converted a missing/invalid balance to `0`, while the live `ai_stock_snapshot.quantity` column also had `DEFAULT 0`. Reconciliation was also converting SQL NULL to zero.
- Fixed Onyx parsing: missing, blank, non-numeric, non-finite and negative current-stock quantities are rejected per row. Explicit numeric zero remains valid. The number parser no longer turns arbitrary text into zero.
- Migration `20261230011600_serialize_import_chunk_with_cancel.sql` now rejects missing, JSON-null, non-number and negative `ai_stock_snapshot.quantity` in the database import RPC, independently of the UI.
- Added `20261230011700_preserve_unknown_onyx_stock.sql` to drop the zero default; existing stored quantities are not rewritten. Missing direct inserts remain NULL.
- Onyx stock reconciliation preserves NULL and reports `unknown_in_onyx`; it no longer compares unknown as zero.
- PostgreSQL 17 disposable fixture now asserts default removal, missing/null/negative rejection, and acceptance of explicitly supplied zero. Unit coverage checks parser and reconciliation. Application and DB checks remain tied to the new exact SHA and are not yet marked passed.
- No live Supabase changes or business-data writes were made.


## Production database repair and final test result — 2026-12-30

- Verified application/source SHA: `815f516c0ffecb07476192dc4f0e57197e4544b5`; follow-up focused-test formatting SHA and current PR HEAD: `3bbf9b548fc0ad180138db9646505546864a80ce`. PR #2 remains OPEN / NOT MERGED; `main` remains `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`.
- Applied all seven reviewed migrations to Supabase project `imrxuwvmgnzbavpdwaty`, in order: import parameter binding; stock-known flag; require known stock for order creation/deduction; verified Onyx sync; safe stale-empty cancellation; chunk/cancel serialization; preserve unknown Onyx quantity (drop the synthetic zero default). Remote migration history confirms versions `20261230021236` through `20261230021317`.
- The stale import task `03efc447-c86b-4ee3-b0b9-f72ff00d36e1` was safely cancelled through the new authenticated RPC after live read-only checks: 534 read, 0 inserted, 0 updated, 0 failed, cursor 0; snapshot 500 keys had 0 matches in existing products. Confirmed status `cancelled`, no `products` lock remains, and audit event `import_cancelled_stale_empty` records `locks_released=1`.
- Live catalog counts after cancellation: products=1 (preserved existing row), categories=0, product_prices=0, orders=0. No catalog/business row was created or modified by this incident.
- Live column verification: `products.stock_known` is NOT NULL DEFAULT false; `ai_stock_snapshot.quantity` has no default and NULL remains unknown.
- Disposable PostgreSQL 17 CI run `52660792325` on the exact current PR head `3bbf9b548fc0ad180138db9646505546864a80ce`: **SUCCESS**. It applied all test migrations and passed the chunk-vs-cancel race, Onyx missing/null/negative quantity rejection, explicit-zero acceptance, legacy-snapshot cancellation refusal, zero-write cancellation, audit, exact lock release and tenant-boundary checks.
- Pull Request CI run `52660792215` on the same exact PR head: configuration/independence **PASS**; recovery/admin runtime contracts **PASS**; TypeScript **PASS**; unit/integration tests **PASS**; focused lint **PASS**; build **PASS**. Repository-wide lint **FAIL** remains with 8,087 errors and 29 warnings (8,116 total); the legacy backlog was not disabled or relabelled as success.
- Vercel project is still `live=false`; latest verified Preview remains an earlier code SHA `8527a1a`, not the current Onyx-fix HEAD. New build is rate-limited on the free plan. No paid upgrade or Production promotion.
- Do NOT retry `الاصناف .xlsx` yet: it has no verified physical stock balance and no real customer-tier sale prices. Products must remain hidden drafts until required business facts exist. No fabricated prices/stock were inserted.
- Remaining release gates: repo-wide lint debt; deploy a Preview for current SHA when free build budget allows; authenticated owner/admin/customer browser and tenant A/B authorization evidence; Recovery Drill; leaked-password protection and function-by-function SECURITY DEFINER review; source data for stock and customer sale tiers. Do not mark production-ready until these are evidenced.


## استئناف 2026-12-30 — حالة الإصلاح الأخيرة

- المستودع الوحيد: `adnanabderab2016-sys/Alnaqeep-trading-portal`. PR #2 مفتوح وغير مدمج؛ `main` لم يتغير.
- SHA التطبيق الحالي محل التحقق: `ce555fe9b03de29edc5eec978cf408ccbec4041d`. تم إصلاح `any` في قارئ التحقق من الأسعار باستخدام `SupabaseClient<Database>`.
- اختبار PostgreSQL 17.12 للاستيراد على SHA التطبيق: SUCCESS (`52663786702`). CI العام أعيد تشغيله على SHA التطبيق وما زال IN_PROGRESS عند آخر قراءة؛ لا تُعامل TypeScript/الاختبارات/Lint/Build كنجاح قبل اكتمال التشغيل.
- Vercel Preview على SHA التطبيق: READY — `https://alnaqeep-trading-portal-k3nk9xje3-aghbari-technologies1.vercel.app`. لا يزال Preview وليس Production.
- النطاق المجاني الثابت `alnaqeep-trading-portal.vercel.app` موثق ومتحقق داخل Vercel، لكنه ما زال يشير إلى Preview أقدم؛ لا تعِد توجيهه قبل إكمال الاختبارات والقبول الأمني.
- تحذير Chrome الأحمر لم يثبت زواله. افحص النطاق في Google Safe Browsing Transparency Report وSearch Console Security Issues، ولا تدخل بيانات المالك/OTP أثناء ظهور التحذير. لا تستخدم `alamri.app`؛ ليس نطاق المستخدم.
- لا Production، لا دمج، لا تغيير نطاق، لا ترقية مدفوعة، ولا بيانات تجارية وهمية. التفاصيل والأدلة في `docs/checkpoints/security-supabase-definer-execution.md`.

## استئناف 2026-12-30 — التصنيف الهرمي واستيراد الأصناف

- المستودع: adnanabderab2016-sys/Alnaqeep-trading-portal، الفرع security/supabase-definer-execution، PR #2 مفتوح وغير مدمج. main بقي على a24c3cc40fad3294493e8d7d8748d45c500ee3a4.
- SHA التطبيق محل التحقق: 3aa4fb9b391325be9729a726012644b435636d77. تم الحفاظ على ميزة الاستنتاج الموجودة بدلاً من إعادة بنائها.
- أضيف استنتاج المجموعة/التصنيف الفرعي من بادئات رقم الصنف؛ الإعداد الافتراضي 3 أرقام للمجموعة و5 للتصنيف الفرعي، مع تشغيل/إيقاف كل مستوى وتعديل الطول.
- معاينة الاستيراد تعرض عدد الأصناف، الاسم المقترح، أكثر الكلمات تكراراً، وإمكان تعديل الاسم. قوائم الوحدات/التعبئة المستبعدة والمرادفات قابلة للتحرير. حالة الصنف المفرد/التعادل معلّمة للمراجعة، وغياب الكلمات الدالة يمنع الاعتماد حتى إدخال اسم.
- التصنيف الصريح الموجود في الملف له الأولوية. تمت إضافة مفتاح تصنيف ثابت ومقيّد بالمؤسسة عبر sku_category_key وsku_prefix، مع إعادة استخدام التصنيفات الحالية وربط الفرع بالأب، ويدخل الإنشاء/التحديث في سجل التدقيق الحالي.
- أضيف حارس يمنع استخراج بادئة رقمية من SKU مختلط بالحروف مثل A-10101010؛ يسمح فقط بالأرقام العربية/الفارسية/اللاتينية مع فواصل شكلية آمنة.
- تحديث التصنيف القائم لم يعد يفترض النجاح: يجب أن تعيد قاعدة البيانات صفاً محدثاً عبر UPDATE RETURNING id قبل متابعة ربط المنتجات.
- ترحيل قاعدة البيانات: supabase/migrations/20261230011800_add_sku_category_identity.sql. أضاف sku_prefix وsku_category_key وفهرس فرادة (organization_id, sku_category_key). جرى توسيع اختبار PostgreSQL 17 ليتحقق من التكرار الآمن، وثبات المعرّف، وربط الأب/الفرع، وعزل المفتاح بين المؤسسات.
- فحص PostgreSQL 17 على SHA التطبيق الحالي 3aa4fb9... كان IN_PROGRESS عند آخر قراءة: run 52668206270. الفحص السابق على SHA 0837811031fc216a7af2ce1de0c3901a813b5554 نجح (52667831723) لكنه ليس بديلاً عن إغلاق تشغيل SHA الحالي.
- CI العام على SHA 3aa4fb9... كان PENDING/IN_PROGRESS عند آخر قراءة: run 52668206278. لم يتم إعلان TypeScript أو Unit/Integration أو Lint المركّز أو Build نجاحاً لهذا SHA. ما زال Lint الكامل التاريخي متعثراً بمخالفات قديمة.
- Vercel لا يزال live=false. نشر SHA 5dc3674... كان قيد البناء، ولم يظهر نشر SHA 3aa4fb9... بعد عند آخر قراءة. لا يوجد رابط معاينة READY مثبت على SHA الحالي، ولا Production.
- قراءة Supabase فقط (لا كتابة): products=0, categories=0, product_prices=0, orders=0؛ العمودان sku_prefix وsku_category_key غير موجودين بعد في قاعدة المتجر. لم يُطبّق الترحيل عليها.
- لم تُدخل بيانات تجارية أو أسعاراً أو مخزوناً وهمياً، ولم يتم دمج PR أو تغيير نطاق أو ترقية مدفوعة أو تشغيل Onyx حي.
- النطاق المجاني يبقى من نوع vercel.app الذي توفره Vercel تلقائياً؛ لا تستخدم alamri.app، ولا تعِد تعيين عنوان ثابت أو Production قبل فحوص السلامة والقبول.
- الخطوة التالية: إغلاق CI وPostgreSQL وVercel على SHA واحد؛ إصلاح أي فشل، ثم تطبيق الترحيل فقط على قاعدة اختبار/معاينة منفصلة ومصرّح بها. بعد ذلك اختبار رحلة الاستيراد وتأكيد التصنيفات وعزل المؤسسات، ثم استكمال شروط الأمان والاستعادة وبيانات الأسعار/المخزون قبل أي قرار إطلاق.


## Price import mapping and Pricing Engine handoff — 2026-12-30

- Current application/test source SHA: `bb4a53599be934de4e84d32e60ec0426c47eb021`. PR #2 remains OPEN / NOT MERGED; `main` remains `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`.
- Generic source headers (`السعر`, `سعر البيع`, `price`, `unit price`, etc.) now map to the canonical base price tier `price_wholesale_wholesale` / `wholesale_wholesale`. The mapping override also supersedes a stale remembered mapping that previously pointed the generic price at wholesale/retail.
- Product-target templates expose all three selectable price fields. Explicitly named wholesale and retail columns still map to their own tiers; a single generic price produces one base-tier price row only. It is not copied into the other two tiers by the import engine.
- Mapping guidance now explains that the base price is the source reference for the three customer price levels. The Pricing Engine's existing preview uses `fallbackToBase: true` so wholesale/retail can take the base value when no rule exists; active tier rules calculate differentiated values. Actual changes continue through the engine's apply path and `price_change_log`, not through import-side duplication.
- Regression coverage added/updated: generic Arabic price maps to base; stale learned mapping cannot redirect it; explicit wholesale/retail labels remain distinct; import emits one base row; Pricing Engine preview falls back to base or calculates differentiated 10%/20% examples from the rule values.
- GitHub Pull Request CI run `52669778362` on exact source SHA `bb4a535...`: configuration/independence **PASS**; recovery/admin runtime contracts **PASS**; TypeScript **PASS**; unit/integration was **IN_PROGRESS** at last observation; full lint, focused lint and Build were still pending. Do not call the full CI passed.
- PostgreSQL 17.12 run `52669778650` on the same SHA: **SUCCESS**. Migrations applied to disposable PostgreSQL 17; chunk-vs-cancel race, zero-write cancellation, audit, matching lock release and tenant-boundary checks all passed. No live business data was written by this feature change.
- Vercel free deployment cap: the latest GitHub Vercel bot response reports `api-deployments-free-per-day` (more than 100 deployments; retry in 24 hours). There is no Vercel deployment for source SHA `bb4a535...`. Latest READY Preview found is older source SHA `5dc3674dd45225ab02559977dce89418cd7ee380`, URL `https://alnaqeep-trading-portal-bjmftuick-aghbari-technologies1.vercel.app`; do not present it as the current release. Project remains `live=false`; stable alias and Production were not changed.
- No Production deploy, `main` merge, stable alias reassignment, custom domain change, paid-plan upgrade, or Supabase business-data write was performed. Continue to keep the real owner credentials out of Preview while the Chrome/Safe Browsing warning remains unverified.
- Next: complete all CI checks on the same code SHA; when the free deployment cap permits, create a Preview from the current tested SHA, verify HTTP/runtime and authenticated browser safety before sharing it; then resume remaining release gates (real stock/prices, tenant A/B, recovery drill, password protection and SECURITY DEFINER review).


## استئناف 2026-12-30 — اعتماد السعر الأساسي والتصنيف الهرمي

- المستودع: `adnanabderab2016-sys/Alnaqeep-trading-portal`، الفرع `security/supabase-definer-execution`، PR #2 مفتوح وغير مدمج؛ `main` لا يزال `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`.
- عمود السعر العام (السعر/سعر البيع/سعر الوحدة/price) يربط الآن بالسعر الأساسي `price_wholesale_wholesale` حصراً. الأعمدة المسمّاة صراحةً بسعر الجملة أو التجزئة تبقى مستقلة؛ لا تُنسخ قيمة واحدة تلقائياً إلى المستويات الثلاثة. رُوعي منع أي تعلّم قديم يحوّل عمود السعر العام إلى الجملة أو التجزئة.
- القوالب القديمة والمخصصة المستهدفة لجدول `products` تُوسّع بخيارات الأسعار الثلاثة داخل شاشة المطابقة، وتُطبع الأرقام العربية إلى قيمة رقمية قبل الحفظ والتحقق من قراءة السعر بعد الكتابة.
- التصنيف الهرمي موجود داخل شاشة استيراد الأصناف: إعداد افتراضي 3 أرقام للمجموعة و5 للفرع، تشغيل/إيقاف كل مستوى، إعداد كلمات مستبعدة ومرادفات، معاينة الأعداد وأعلى الكلمات المتكررة، وتحرير أسماء العقد قبل الاعتماد. التصنيف الصريح له الأولوية؛ حالات الصنف المفرد/التعادل/غياب الكلمات موضحة، وغياب الإشارة يتطلب تسمية يدوية ذات معنى.
- إنشاء التصنيفات الجديدة يتم عبر `runImportJob` مع تحقق نتيجة المهمة والقراءة بعد الكتابة؛ هوية المسار فريدة ضمن المؤسسة عبر `sku_category_key`، وعقدة الفرع ترتبط بمعرّف الأب. أضيف تدقيق `import.product_categories_inferred`.
- الترحيل `20261230011800_add_sku_category_identity.sql` واختبارات PostgreSQL 17 تغطي ثبات الهوية عند إعادة الاستيراد، ربط الأب/الفرع، وعزل المؤسسة.
- آخر SHA اختُبر قبل هذا التحديث التوثيقي/التنسيقي: `bb4a53599be934de4e84d32e60ec0426c47eb021`: TypeScript SUCCESS، Unit/Integration SUCCESS، PostgreSQL 17 SUCCESS، Build SUCCESS. فحص Lint الشامل فشل بسبب المخالفات التاريخية بالمستودع، وفحص Lint المركّز وجد أخطاء تنسيق محدودة في قوالب واختبارات/رسالة المطابقة؛ يجري تصحيحها هنا وإعادة التحقق على SHA الجديد.
- Vercel لم يُظهر نشر Preview مطابقاً لـ`bb4a535...` (استعلام deployments حسب SHA أعاد صفراً). لا تفتح نسخة أقدم على أنها آخر تحديث؛ لا توجد حالياً معاينة Vercel مثبتة على هذا الرأس بسبب حد البناء المجاني السابق.
- تحذير Chrome/Safe Browsing خارج تحكم كود الواجهة ولم يُدّعَ زواله. لم تُستخدم بيانات دخول المالك/OTP أثناء وجود التحذير.
- لم يُدمج PR إلى `main`، ولم يُطبق الترحيل على قاعدة المتجر الحية، ولم تُكتب بيانات تجارية وهمية أو إنتاجية.
- التالي: إغلاق TypeScript/Unit/Focused Lint/Build/PostgreSQL 17 على SHA الجديد نفسه؛ إعادة فحص النشر قبل مشاركة أي رابط. لا دمج أو إطلاق Production دون P3 وموافقات وأدلة القبول والأمان والاستعادة.


## متابعة 2026-12-30 — اختبار fallback لسعر الأساس في الطلب

- أضيف ترحيل `20261230011900_use_base_price_fallback_for_customer_orders.sql`: سعر الفئة الصريح يتقدم؛ عند غيابه فقط يستخدم سعر الأساس داخل المؤسسة. السعر الصريح الموجود لكنه صفري/غير صالح يرفض الطلب ولا يتجاوز إلى fallback.
- ضبط مصدر السعر داخل حلقة إنشاء الطلب لكل بند؛ هذا يمنع تسرب مصدر fallback من البند السابق إلى لقطة بند لاحق له override.
- فشل أول اختبار PostgreSQL لهذا الترحيل لأن workflow أشار إلى `scripts/customer-order-pricing-postgres.sql` غير الموجود؛ يجري إنشاء ملف الاختبار وإضافته إلى fixture مع مخطط profile/order/items/price اللازم لتشغيل `create_order` فعلياً على PostgreSQL 17.
- الاختبار المتعدد البنود يثبت مصدر كل سطر على حدة (fallback/override)، ويرفض override الصفري، ويرفض صنف مؤسسة أخرى، ويتأكد من عدم ترك طلب جزئي.
- لا يطبق هذا الترحيل على قاعدة الإنتاج؛ جميع الكتابات داخل PostgreSQL 17 مؤقتة للاختبار.


## Generic price mapping, Pricing Engine fallback and SKU categories — 2026-12-30

- Verified application/source SHA: `6df757f78bfd57a83eb31be7479b0e62189c9f7a`. PR #2 remains OPEN / NOT MERGED; `main` is unchanged at `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`.
- Import mapping: generic headers such as `السعر`, `سعر البيع`, `سعر الوحدة`, and `price` are forced to the single base field `price_wholesale_wholesale` even when stale learned mappings exist. The three base/wholesale/retail choices remain visible for all product-target templates; explicitly named wholesale/retail columns remain separate. Switching templates rebuilds the review plan.
- Persistence: a generic price is written once to the base tier only. It is never copied to the wholesale and retail rows. Pricing Engine preview can use the base as fallback or calculate differentiated tier values from explicit rules. Existing explicit tier rows take priority at order time.
- Order source: migration `20261230011900_use_base_price_fallback_for_customer_orders.sql` adds tenant-scoped fallback to the base tier only when the requested tier has no row. A present but invalid tier price is rejected rather than bypassed. The order snapshot records each line's source tier; source state is reset per line.
- Product visibility: a new product or an older hidden draft becomes publish-eligible only after the import supplies known stock and a positive base price, and the application reads back the persisted stock and base price. Wholesale/retail overrides are optional and managed through Pricing Engine.
- SKU hierarchy: the product import path contains configurable prefix-based group/subcategory inference, repeat-word naming, editable preview and explicit category assignment. Migration `20261230011800_add_sku_category_identity.sql` is required by this source path.
- CI on exact application SHA `6df757f...`, run `52671300087`: configuration/independence **PASS**; recovery/admin runtime contracts **PASS**; TypeScript **PASS**; unit/integration **PASS**; focused lint for new safety modules **PASS**; Build **PASS**; repository-wide lint **FAIL** due existing repository-wide Prettier/ESLint debt outside this change. It has not been disabled or counted as success.
- PostgreSQL 17.12 disposable run `52671300095` on the same SHA: **SUCCESS**. It applied migrations in a temporary database and passed the import chunk/cancel race, zero-write cancellation, audit/lock/tenant checks, customer base-price fallback, explicit tier priority, per-line price provenance, invalid override rejection and tenant boundary. Test data was disposable; no store business data was written.
- Supabase live read-only verification: migration history ends at `20261230021317_preserve_unknown_onyx_stock`; migrations 118 and 119 are **not applied**. The live `categories` table does not yet contain `sku_prefix` or `sku_category_key`. The live `create_order(jsonb,text)` function does not yet contain `base_price_fallback` or `source_tier`. Consequently, category identity persistence and base-price fallback are source/test-ready but **not enabled in the connected live database**. Do not claim the live store has these behaviors until the migrations are approved, applied and read back.
- No live database migration or business-data write was made; no products, categories, stock or prices were fabricated. No Production deploy, PR merge, `main` update, stable alias reassignment, custom domain, paid upgrade or live Onyx action was performed.
- Vercel has no deployment for source SHA `6df757f...`. The latest READY Preview is an older SHA and is not to be presented as the current release. Project `live=false`. Free-plan deployment cap remains a blocker; do not upgrade the plan. Chrome/Safe Browsing warning status remains unverified and cannot be hidden by UI code. Do not use owner credentials on a preview while the warning remains.
- Remaining release gates: review/apply migrations 118/119 to the appropriate environment after approved backup and recovery procedure; verify categories and order fallback from the connected app; finish repository-wide lint debt; obtain a fresh Preview on the exact code SHA when Vercel's free build cap permits; authenticated browser acceptance, tenant A/B and recovery drill; resolve the Safe Browsing review before owner login; then run P1/P2/P3 release acceptance. No Production readiness claim until all gates close.



## Pricing import and Smart Pricing RPC repair — 2026-12-31

- Current implementation branch: `security/supabase-definer-execution`; PR #2 remains **OPEN / NOT MERGED**. `main` remains `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`. The implementation head before this documentation/test-marker update is `b82065709f8bd8fe997b35fefc40152db2d4ff6e`.
- Root cause confirmed by read-only inspection of Supabase project `imrxuwvmgnzbavpdwaty`: `public.apply_pricing_batch(uuid,jsonb,text,text)` and `public.pricing_apply_batches` are both **absent**. The migration ledger ends at `20261230225443_scope_category_name_uniqueness`; migrations `20261231010000`, `20261231020000`, `20261231030000`, and `20261231040000` are not applied. This is why PostgREST cannot resolve the RPC from either Pricing Engine or the new atomic import path.
- Live read-only database snapshot: project `ACTIVE_HEALTHY`, PostgreSQL 17.12; 537 products, **12 existing product-price rows**, 0 price-change log rows; the 12 existing prices have not been changed. Do not assume the catalog is empty.
- Source repair includes:
  - generic `السعر`, `سعر البيع`, `base_price`, and `price_wholesale_of_wholesale` map to the one canonical base tier `wholesale_wholesale`; explicit wholesale/retail columns remain independently mapped, and all three price options appear in legacy/custom product templates;
  - price inputs reject non-positive/invalid values with SKU + spreadsheet row diagnostics, de-duplicate identical SKU/tier rows, and reject conflicting duplicates;
  - import batches of up to 500 rows call the same atomic, tenant-checked `apply_pricing_batch` RPC as Pricing Engine. Prices, detailed change history, audit, and outbox remain in one transaction. Client read-back confirms exact values before the success notice reports the number of saved prices;
  - deterministic import batch IDs include SHA-256 file identity, import version, chunk index, and canonical row payload: retrying the same version replays, while an explicitly new file version gets a distinct key;
  - the RPC validates `can_edit_prices`, locks product/price rows, supports Pricing Engine stale-preview checks, captures an imported row's previous price under lock (including the missing-tier baseline of zero), and notifies PostgREST to reload its schema cache;
  - migration `20261231040000_import_prices_atomically_and_enforce_price_permissions.sql` is based on the latest `stock_known`-preserving import RPC. An earlier disposable PG17 attempt caught an older-definition regression; it was corrected before acceptance.
- Exact implementation SHA `b82065709f8bd8fe997b35fefc40152db2d4ff6e`:
  - PostgreSQL 17 run `52887058929`: **SUCCESS**, including schema migration fixture, import/cancel race, zero-write/tenant guard, base-price order fallback, device/profile/health checks, atomic price writes, old-price baseline, idempotent replay, audit, and outbox rollback.
  - PR CI run `52887063613`: configuration/independence **PASS**; recovery/admin runtime **PASS**; TypeScript **PASS**; Unit/Integration **PASS (54/54 test files)**; focused lint **PASS**; build **PASS**. Repository-wide lint **FAIL** at 8,225 problems (8,196 errors, 29 warnings), improving the recorded 8,242-problem baseline by 17 but remaining a failed gate. Do not call overall CI green.
- Production database gate: no live migration has been applied. The active handoff requires a verified backup and approved recovery procedure before production DDL. Available Supabase tools provide no backup/restore operation, and no backup proof was found; therefore keep `310100 → 310200 → 310300 → 310400` staged only. After backup/recovery approval, apply in timestamp order and verify RPC signature/argument names, grants, table, PostgREST cache, and unchanged existing price rows before enabling live import. Do not invoke a test price write against production.
- No product-price DML/import, PR merge, `main` update, Vercel build/deployment, Production promotion, alias change, or paid service was used. P3 owns review/merge and global status updates.
- The expected acceptance matrix path `docs/bolt-source-reconciliation/REMAINING_SCREEN_ACCEPTANCE_MATRIX_2026-10-22.csv` is not present in this repository tree at this head; no substitute matrix was invented. `AGENTS.md` and this active handoff were checked.
- Next: complete the exact-SHA CI rerun after this checkpoint/test marker commit; then obtain documented backup/recovery approval before applying the four live migrations. After the DB function is installed, the latest app code still needs a matching Preview/browser acceptance before any real workbook import. Start with dry-run, verify the mapped base/explicit tiers and row/SKU diagnostics, then apply the user's actual price workbook. No release-readiness claim until the live function and browser import are verified.


# Current authoritative status — 2027-01-01 (overrides historical snapshots above)

## Current source and tested revision
- Only repository: `adnanabderab2016-sys/Alnaqeep-trading-portal`.
- Branch: `security/supabase-definer-execution`. Code SHA verified by both GitHub Actions and disposable PostgreSQL 17: `54a8df7e76c6bb88806107ae0de9150736073069`.
- PR #2 remains OPEN and targets `main`. `main` remains `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`. PR #10 and #11 are merged into the integration branch; do not redo them.
- Pull Request CI #53090312106: TypeScript, 54/54 test files, changed-file lint regression gate, focused lint, config/recovery contracts and Vite/Nitro build PASS. Full lint is NOT PASS: 786 errors and 29 warnings remain (760 `no-explicit-any`).
- PostgreSQL 17 #53090312081: PASS on the exact same source SHA; disposable database only. Covers fractional stock, Onyx incomplete quantity/rollback, import cancel race, tenant checks, order price fallback, pricing atomicity/idempotency and outbox rollback.

## Live database state (read-only)
- Supabase `imrxuwvmgnzbavpdwaty`, PostgreSQL 17.12, ACTIVE_HEALTHY.
- products 537; product_prices 320; price_change_log 308; categories 0; orders 0; stock_known products 0.
- Atomic pricing RPC exists. Direct SELECT/INSERT to `pricing_apply_batches` is denied to anon and authenticated; anon cannot execute the pricing RPC.
- products.stock and stock_baseline, and order_items.quantity, remain integer. No `product_units` table exists. Migrations `20270101040000` and `20270101041000` remain unapplied.
- No production write, migration, import, price change, or stock change has been executed.

## Workbook integrity
- Saved file: `/Alnaqeep/Source Workbooks/الاصناف مع التسعيرة مع المخزون.csv - Copy.xlsx`.
- Recomputed SHA-256: `9f0b7bf69e360b41c5f9b1f0c846f92a709cc80532147f0fa2fd16a050e8f5b8`.
- 436 rows; 366 unique SKUs; 70 have multiple units; 62 have conflicting prices across units; 28 fractional stock rows; 66 zero-price rows across 58 unique SKUs.
- The prior 308 pricing change records already exist. Do not replay them. Do not infer unit conversion factors from unit labels or price ratios. Hold multi-unit rows until an authoritative conversion table and end-to-end unit support exist; zero-price rows remain unpublished.

## Security, recovery and browser
- Supabase Security Advisor: 46 authenticated-executable SECURITY DEFINER findings; anon execution was false for the inspected functions. This does NOT close review: examine each function's authorization, tenant scope, grants and search_path before changing permissions.
- Leaked Password Protection is disabled and remains a security warning.
- Recovery Drill not executed. It requires three GitHub secrets, including a different explicitly disposable restore database. Do not run until this target is confirmed safe; no secrets in repository/chat.
- Chrome/Safe Browsing status is not proven cleared. Do not hide the warning or ask the owner to log in on an unverified preview.

## Free domain and deployment
- Vercel project `alnaqeep-trading-portal`, Hobby team `aghbari-technologies1`, `live=false`.
- `alnaqeep-trading-portal.vercel.app` is verified/attached but currently aliases deployment SHA `7d38ebcfa539dab3bca4c2c4bce0cc780c79de65`, which is old.
- Latest READY preview found is SHA `00290ab6f31d3ff6b4164787c0b2b40be5b36d5b`, also behind the tested integration head. No deployment exists for `54a8df7e...`.
- Preserve all Vercel free deployment quota until final release. Never use `alamri.app`.

## Next execution order
1. Implement full unit-aware catalog/price/order/stock contracts only with authoritative unit definitions; otherwise keep the 70 multi-unit SKUs blocked.
2. Configure and complete encrypted backup + restore drill to a separate disposable database.
3. Complete function-by-function SECURITY DEFINER review; enable leaked-password protection.
4. Apply fractional-stock migrations only after verified recovery proof and controlled approval; verify schema and rollback contracts.
5. Complete tenant A/B RLS and authenticated browser acceptance after Safe Browsing is independently cleared/verified.
6. Re-run final checks and only then integrate PR #2 to main, deploy once to Vercel, and assign the verified free domain. No Production readiness claim before all gates pass.

This section is authoritative over older historical counts/statuses above. No main merge, Vercel deployment, free-credit use, or live Supabase business-data write occurred in this execution.
