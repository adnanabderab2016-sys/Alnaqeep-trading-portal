# Security checkpoint — Supabase / SECURITY DEFINER

Updated: 2026-12-30 (Asia/Aden)

## Ownership / reference

- Repository: `adnanabderab2016-sys/Alnaqeep-trading-portal`
- Owned branch: `security/supabase-definer-execution`
- PR #2: open, not merged.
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
- PR #2 is still open, mergeable, and separate from `main`.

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

---

## Execution update — 2026-12-30

### Current source and deployment evidence

- Source branch head observed before this checkpoint update: `bfb9b74b49e12d70078bb640fb51d059e9ec9a19`.
- PR #2 is OPEN, NOT MERGED, and currently not a draft; base branch is `main` at `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`.
- Vercel Preview deployment `dpl_5DfnDaW1muEamE6KtF7rdBtWM16Z` is `READY`, target `preview`, source branch `security/supabase-definer-execution`, source SHA `bfb9b74b49e12d70078bb640fb51d059e9ec9a19`.
- A verified Vercel-provided project hostname `alnaqeep-trading-portal.vercel.app` was assigned to that Preview deployment. Alias lookup confirmed that it resolves to deployment `dpl_5DfnDaW1muEamE6KtF7rdBtWM16Z`. This is a free temporary `.vercel.app` hostname; no third-party/custom domain was added.
- The alias remains a Preview route. No promotion to Production or production-domain release was performed.
- The prior project-specific temporary hostname `alnaqeep-trading-portal-i7rkj2zwj-aghbari-technologies1.vercel.app` remains the underlying deployment URL.

### Exact CI result and limitation

- Pull Request CI run `52642429888` completed with `failure`.
- It checked out GitHub's synthetic PR merge commit `558e65849836c53d907f00d7e769f7a78e3d4efe`, which combines PR head `bfb9b74b49e12d70078bb640fb51d059e9ec9a19` with base `a24c3cc40fad3294493e8d7d8748d45c500ee3a4`. Therefore this run is not recorded as an exact-head-SHA test for `bfb9b74...`.
- Passing steps on that merge commit: configuration/independence checks, recovery/admin runtime contracts, TypeScript, unit/integration tests, focused security lint, and production build.
- Failing step: repository-wide `bun run lint`: 8,130 problems (8,101 errors and 29 warnings). The log includes repository-wide Prettier violations. This remains a real CI failure; lint was not disabled or reclassified as success.
- Vercel itself reported the branch-SHA Preview deployment as READY. A successful deployment build does not substitute for the missing exact-head CI gate.

### Latest database evidence

Read-only checks against Supabase project `imrxuwvmgnzbavpdwaty` confirmed:
- Project status `ACTIVE_HEALTHY`, PostgreSQL 17.12.
- Migration history contains 102 entries.
- Profiles: 1; user_roles: 2.
- Categories: 0; products: 0; product prices: 0; orders: 0; order items: 0.
- Supabase Security Advisor currently reports leaked-password protection disabled and 44 authenticated-executable SECURITY DEFINER functions. These require deliberate configuration/function-by-function review; do not blanket-revoke.
- No commercial backup was present in the repository evidence, no real business data was restored, and no Recovery Drill was run.

### Current blockers / release decision

1. Do not mark release-ready: no real catalog/prices/stock/customer/order data has been restored.
2. No tenant-B organization exists for a complete two-tenant allow/deny acceptance test.
3. Recovery Drill still requires a confirmed disposable target and encrypted-backup secrets.
4. Leaked-password protection remains disabled, and SECURITY DEFINER warnings remain unresolved individually.
5. Full lint fails; the PR CI run was on a merge commit, not the exact branch head.
6. Authenticated owner/admin/customer browser journeys and Safe Browsing status for the new hostname have not been independently verified. Do not ask for or store the owner's password/OTP.

### Next steps

- Resolve the lint debt without weakening the lint policy, and obtain a CI run tied to the exact branch SHA.
- Obtain the authorized original commercial backup, then restore and reconcile product/category/price/stock data with auditable counts.
- Complete tenant A/B negative-access evidence and Recovery Drill against a separate disposable database.
- Verify the temporary hostname and login journeys in a real browser without entering the owner's credentials until browser safety checks are clear.
- Only after those gates pass, review and authorize Production deployment.