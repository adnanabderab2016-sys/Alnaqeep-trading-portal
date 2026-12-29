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
