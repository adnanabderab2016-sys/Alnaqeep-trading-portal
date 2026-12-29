# Security checkpoint — Supabase / SECURITY DEFINER

Updated: 2026-12-30 (Asia/Aden)

## Ownership / reference

- Repository: `adnanabderab2016-sys/Alnaqeep-trading-portal`
- Owned branch: `security/supabase-definer-execution`
- PR #2: open, draft, not merged.
- Last source SHA before this checkpoint commit: `d86e72304ec69c0d0fe84a723061de23551935fd`
- Main/base SHA: `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`
- No production deployment, production DB write, custom-domain change, paid service, or live Onyx activation was performed.

## Applied preview database migrations

All three versions below are present in the Supabase preview migration history and have matching SQL files in `supabase/migrations/`:

1. `20261229223452_harden_import_conflict_target_and_onyx_rate_limit.sql`
   - Strictly validates import table/conflict inputs against an allowlist and real unique indexes.
   - Rejects SQL fragments in import conflict targets.
   - Pins reviewed SECURITY DEFINER functions to `search_path=public, pg_temp`.
   - Removes direct anon/authenticated access to Onyx rate-limit state and RPC; keeps service-role access.

2. `20261229224543_scope_definer_mutations_to_organization.sql`
   - Scopes AI stock reconciliation, Onyx reconciliation, user/device management, restore points, search reindex and import job/snapshot/lock operations to `current_org_id()`.
   - Makes `ai_stock_latest_by_sku` a security-invoker view with tenant filter.
   - Makes import locks tenant-scoped with the composite key `(organization_id, table_name)`.

3. `20261229224823_harden_import_upsert_org_race.sql`
   - Prevents cross-tenant unique-key collisions from changing another tenant's row, including the conflict-race window inside `ON CONFLICT DO UPDATE`.
   - Rejects a skipped cross-organization conflict with SQLSTATE 23505.

## Verification

- Supabase preview is ACTIVE_HEALTHY on PostgreSQL 17.12.
- Verified anon cannot execute `import_upsert_chunk`, `import_undo_job`, or `onyx_rate_check`; anon cannot read `onyx_rate_limit`; service_role can still call Onyx rate RPC.
- The database's `force_org_id()` trigger rejected a cross-organization write probe within a rolled-back transaction. No probe rows persisted. This is not a substitute for a full two-organization end-to-end test.
- On SHA `bc99196751f4bae3dc39d7dfec7c4098397500a9`, CI passed TypeScript and unit/integration tests. Repository-wide Lint failed (8,134 findings, mostly pre-existing formatting / `no-explicit-any` / architecture-rule debt); Build was skipped in that run.
- CI workflow was then changed to run focused lint on the two changed password files and attempt Build even if repository-wide Lint fails. The new run `52631212825` for SHA `d86e72304ec69c0d0fe84a723061de23551935fd` was pending with no job result at checkpoint time. Do not report it as pass.
- Vercel Preview `dpl_H4Wkw7wSJM3fNjgJmfEBLyLr8EpP` for SHA `d86e72304ec69c0d0fe84a723061de23551935fd` was still BUILDING at checkpoint time. Previous Preview SHA `bc99196751f4bae3dc39d7dfec7c4098397500a9` was READY. Both are Preview only (`target: null`).
- PR #2 is still open/draft, mergeable, and separate from `main`.

## Actual business data — untouched

Current preview counts:
- Profiles: 1
- Products: 0
- Categories: 0
- Product prices: 0
- Orders: 0
- Import jobs: 0
- Restore points: 0
- AI stock snapshot rows: 0

No demo products, customer records, stock, invoices, payments, or orders were added.

## Remaining blockers — not launch-ready

1. Repository-wide lint debt remains unresolved; it is visible and not disabled or reported as passing.
2. Real two-organization authorization evidence remains BLOCKED: only one organization is provisioned, so no complete tenant A/B browser/API isolation test exists.
3. The original commercial data backup is not available in the project; no import/restore of real store data has been done.
4. Recovery Drill was not executed. It requires dedicated GitHub secrets for the source database, a separate disposable restore target, and a strong artifact encryption key. Never point the restore target to production.
5. Supabase leaked-password protection remains disabled in current project settings. No plan upgrade or paid add-on was made.
6. Owner login, admin screens, customer checkout, and responsive browser acceptance still need a real authenticated browser session. No credentials, passwords or OTP were requested or stored.
7. No SMS/OTP provider has been enabled or verified.
8. No production deployment, final domain, or real accounting/Onyx integration has been authorized or performed.
9. Remaining authenticated SECURITY DEFINER warnings must be reviewed individually. The generic count (44) is not itself proof of 44 exploitable vulnerabilities; do not blanket-revoke functions used by RLS and application RPCs.

## Next controlled steps

- Verify CI run `52631212825` and Vercel deployment `dpl_H4Wkw7wSJM3fNjgJmfEBLyLr8EpP` against the exact current SHA.
- Resolve the repository-wide lint debt without disabling security rules.
- Obtain the authorized commercial backup and configure a disposable recovery target before a restore drill.
- Provision a genuine second organization in a controlled test environment, then collect explicit allow/deny evidence for tenant A/B.
- Complete browser login and admin/customer journeys before considering any release.


## Follow-up slice — Unified import approval freeze

- Updated: 2026-12-30 (Asia/Aden)
- Source base SHA: `aff5d4940610b172cfbc168cbd034acb4f8a790c`
- Fix branch: `fix/unified-import-quality-approval`
- Fix head SHA before CI trigger adjustment: `9b9e07db2196b7bc6b966840adeafc666904dd21`
- PR #3: open, targets `security/supabase-definer-execution`, not merged.
- Root cause: the data-quality report compared the internal key `sku` against raw source headers (for example Arabic `رقم الصنف`) instead of mapped rows. It therefore reported all 639 rows as missing a key and held the file at 62%. The UI approval button also checked only `sandbox.canApply`, so its human-review checkbox could not enable an eligible review hold. Auto template scoring could select the stock-balance template for a product-master file when no stock column was present.
- Changes: compute key completeness from sanitized/mapped rows; select the stock template only when a stock field is mapped; add `رقم الباركود` as a barcode alias; share a strict eligibility helper between the UI and server; clear human approval whenever the reviewed input or mapping changes; add regression tests.
- Tests added: `src/lib/platform/quality.test.ts`, `src/lib/platform/templates.test.ts`. Automated execution remains pending; do not count as PASS until CI on the exact final SHA succeeds.
- CI workflow trigger: expanded pull_request target branches to include `security/supabase-definer-execution`; previous workflow only targeted `main`, so it did not run for this stacked PR.
- Deployment: Vercel commit status was pending for the pre-workflow-adjustment head; a Vercel API read returned 403 in this session. No preview URL is being declared ready from that result.
- Safety: no import was applied; no product, category, stock, price, or import-job rows were written; no preview database mutation, production deployment, PR merge, or main-branch update was performed.

- Final review hardening at code SHA `370dac929e13a75900a7691699df7c784f617008`: a human quality-review approval cannot override a configured `qualityMinScore` threshold; product master and stock templates explicitly map common Arabic pack/unit aliases; the auto-template fallback also refuses the stock-balance template unless a stock field is mapped. A regression test covers the fallback.
- Local test execution was attempted against the public repository but this runtime could not resolve `github.com`; no local test/build result is claimed. GitHub Actions still has no run for this stacked PR at checkpoint time. Vercel status remains pending, and its deployment API is inaccessible to this session (403). These gates remain BLOCKED/PENDING, not PASS.

## Import correction — user file 639 rows / 13 columns

- Updated: 2026-12-30 (Asia/Aden)
- The previous fix slice was not ready for user testing: CI exposed two failing template-selection tests, so its test result was correctly treated as failure and not PASS.
- Additional root cause: `onPick` preferred the previous React `templateKey` before classifying a newly selected file. Re-uploading therefore preserved the old "قالب أرصدة المخزون" selection.
- Corrected selection: every new file is classified from its own headers; previous template selection is cleared. Product master, stock balances, warehouse snapshots and stock movements are now separated by semantic header requirements. The movement template requires a movement-specific header; stock requires a balance/quantity header.
- Stock-only protection: the stock template now requires its balance field. The preview disables approval if comparison is unavailable or if any row would be inserted as a new product. The server rechecks all SKU values against active existing products before any category/product write and rejects unknown SKUs; this import path cannot create new products.
- User workbook evidence supplied in chat: 639 rows, 13 columns; non-matching columns include `الاسم الأجنبي`, `رقم الباركود`, `العبوه`, `وحدة رئيسية`, `نوع الصنف`, `التكلفة الأولية`, group references. These are treated as a product-master file unless the workbook actually supplies a balance column.
- Regression coverage added for the 13-column catalog, stock vs movement classification, and manual stock-template selection without a balance column.
- CI was scoped to lint the new regression tests; previous focused lint checked unrelated legacy password files. The exact final SHA still requires successful CI before acceptance.
- No file rows were imported, and no product, category, balance or price data was written or changed.

## Latest follow-up — import catalog and repeated new-order alerts

- Updated: 2026-12-30 (Asia/Aden)
- Latest fix branch SHA: `241399a3a39819c3b7ab2280e5077c74d29dfae9`
- PR #3 remains open and targets `security/supabase-definer-execution`; no merge to `main`.
- Import root cause: quality-key completeness must use mapped/sanitized rows rather than raw Arabic source headers. Existing mapping records were inspected and are correct: `رقمالصنف → sku`, `اسمالصنف → name`, `وحده → unit`; no mapping records were deleted or rewritten.
- Template routing was strengthened: product master files with explicit SKU + name map to `products.master`; stock-only templates need explicit quantity/balance headers; movement templates need explicit movement-specific headers; warehouse templates need an explicit warehouse header. A newly selected file resets stale template selection and starts auto-detection again. Regression tests cover the supplied 13-column catalog header pattern.
- Human-review approval remains limited: it cannot bypass configured `qualityMinScore`, missing required fields, or other structural blockers. Mapped keys and data integrity remain hard checks.
- Repeated order alert mitigation: admin Realtime INSERT still invalidates the order queries, but sound/toast/banner are emitted only once per order UUID per browser session window (60 minutes). A regression test covers duplicate IDs, separate IDs, expiry, and missing IDs.
- Preview Supabase verification (read-only): zero orders and zero order-linked notifications in the preceding 24 hours at the time checked; no duplicate order writes were found in that preview database. This does not establish the state of any separate live/production project.
- CI: the prior run for SHA `5fc67c9aa941bd1717f4422956f00eec1d18a257` had TypeScript, unit tests, and build successful; repository-wide lint and focused lint failed due existing formatting/any debt. Focused lint was narrowed to new regression test files, those tests were formatted, and `src/lib/admin-alerts.test.ts` was added to the focused check. No CI run is yet recorded for final SHA `241399a3a39819c3b7ab2280e5077c74d29dfae9` in the latest check.
- Vercel branch Preview URL: `https://alnaqeep-trading-portal-git-fix-un-3e964d-aghbari-technologies1.vercel.app`. Vercel status for the final SHA was `PENDING` at checkpoint time; do not tell the user to test it until GitHub status becomes `success`.
- No import was applied; no product, category, stock, price, order, or notification database rows were written. No production deployment, branch merge, or `main` update was performed.

## Repeated admin new-order alert — same preview slice

- The user also reported recurring "new order" alerts. Root cause confirmed in `src/routes/admin.tsx`: shared Realtime callbacks can be invoked with no payload when the browser reconnects and with `{ source: "polling" }` every 15 seconds during WebSocket fallback. The prior handler treated every non-notifications callback as an order insert.
- The main admin-layout alert now requires a real `schema=public, table=orders, eventType=INSERT` payload with a non-empty `new.id`; reconnect/polling and other table events only refresh counts or are ignored.
- Per-order alert claims are deduplicated for five minutes across admin tabs using memory plus same-origin localStorage.
- The separate `/admin/orders` page also has an order-ID dedupe helper and tests for repeated INSERT delivery.
- No order or notification rows were inserted/deleted/changed to test this fix.

## Final alert-source consolidation — same issue follow-up

- Updated: 2026-12-30 (Asia/Aden)
- Code head before this checkpoint update: `0a24a94e728ec99296907f5f13583dfb48839206`.
- Additional duplication source found: both the AdminShell route (`src/routes/admin.tsx`) and nested orders page (`src/routes/admin.orders.tsx`) emitted an alert for the same orders INSERT. Independent per-page deduplication did not prevent two alerts from the two mounted subscriptions.
- The AdminShell is now the sole source for the new-order toast, beep, and desktop notification. It requires a genuine `schema=public, table=orders, eventType=INSERT` payload with a non-empty `new.id`, rejects polling/reconnect/other-table callbacks, and claims the order ID for five minutes across admin tabs using the shared helper.
- The nested orders page now only invalidates order queries; it no longer emits a toast, sound, or a second flash banner. Its sound toggle now writes the same `admin_alert_sound` preference used by the AdminShell.
- Import compile blocker identified by CI (`hasStock` referenced but undefined in `buildAutoTemplate`) has been fixed by computing the explicit stock-header flag in that fallback function. Regression test formatting was corrected. The focused CI step only targets the import/notification regression tests; the repo-wide lint remains an independent debt gate.
- Latest CI at checkpoint time: pending/queued for the code head; prior run found and exposed the TypeScript issue above. Do not report PASS until a completed run for the checkpoint's exact final SHA.
- Latest Vercel Preview: pending for the code head. Preview alias remains `https://alnaqeep-trading-portal-git-fix-un-3e964d-aghbari-technologies1.vercel.app`; do not ask the user to test until deployment status is success.
- No orders, notifications, products, categories, stock, prices or import jobs were written. No production deploy, merge or main update was performed.

## Final verification — catalog import + repeated order alert

Updated: 2026-12-30 (Asia/Aden)

- Runtime/source SHA verified by CI and Vercel: `456c1eaa9b857b437a85d79de2eb8550a04738f8`.
- GitHub Actions run #29: `52637601764`.
  - Configuration and independence checks: PASS.
  - Recovery/admin-runtime contracts: PASS.
  - TypeScript: PASS.
  - Unit and integration tests: PASS.
  - Focused lint for import/notification regression tests: PASS.
  - Vite/Nitro production build: PASS.
  - Repository-wide lint: FAIL (8,148 findings: 8,119 errors, 29 warnings; known repository-wide debt). This is not reported as passing and remains a separate blocker.
- Vercel Preview status for the same source SHA: SUCCESS/READY. Preview alias: `https://alnaqeep-trading-portal-git-fix-un-3e964d-aghbari-technologies1.vercel.app`. Preview only; no production deployment.
- Preview Supabase read-only aggregate at checkpoint time: orders total = 0; notifications total in last 24h = 0; order-linked notifications in last 24h = 0; request-title notifications in last 24h = 0. These are preview-project counts, not evidence about any other deployment.
- Import fix now recalculates SKU completeness from mapped rows; a new workbook triggers fresh semantic template detection; stock template requires a balance column and is blocked from creating new SKUs; approval stays disabled if stock comparison is unavailable or predicts inserts.
- Notification fix makes AdminShell the only new-order toast/sound/desktop alert source; only a real `public.orders INSERT` with a valid order ID is eligible. Polling/reconnect callbacks do not trigger alerts; the orders page only refreshes list data and displays a visual update.
- PR #3 remains open against `security/supabase-definer-execution`, not merged. PR #4 was closed as a duplicate after its notification behavior was consolidated into PR #3.
- Safety: no user workbook was applied; no products, categories, stock, prices, orders, or notifications were inserted/updated/deleted; no production database write, production deployment, or main-branch change was made.
- This checkpoint evidence is tied to source SHA `456c1eaa...`; the following commit updates this checkpoint only and does not change runtime source.
