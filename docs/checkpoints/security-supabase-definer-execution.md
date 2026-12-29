# Security checkpoint — Supabase / SECURITY DEFINER

Updated: 2026-12-30 (Asia/Aden)

## Ownership and scope

- Owned branch: `security/supabase-definer-execution`
- Repository: `adnanabderab2016-sys/Alnaqeep-trading-portal`
- PR: #2 (open, draft; not merged)
- No production deployment, production DB mutation, custom domain change, or live Onyx activation was performed.

## Applied to Supabase preview

- `20261229223452_harden_import_conflict_target_and_onyx_rate_limit`
  - Validates import conflict targets against actual unique indexes.
  - Rejects SQL fragments in the conflict target.
  - Explicitly sets `search_path=public, pg_temp` on reviewed SECURITY DEFINER RPCs.
  - Removes direct client access to Onyx rate-limit state and RPC; retains service-role access.
- `20261229224543_scope_definer_mutations_to_organization`
  - Scopes AI stock sync, Onyx reconciliation, user/device management, restore points, search reindex and import snapshot/undo/job/lock RPCs to the active organization.
  - Converts `ai_stock_latest_by_sku` to a security-invoker view.
  - Scopes import locks with a composite `(organization_id, table_name)` primary key.
- `20261229224823_harden_import_upsert_org_race`
  - Rechecks organization ownership inside the `ON CONFLICT DO UPDATE` clause and rejects a cross-organization conflict rather than updating the other tenant's row.

The migration files in this branch are kept in exact timestamp order and correspond to the versions recorded by the preview database.

## Verified evidence

- Supabase preview: ACTIVE_HEALTHY, PostgreSQL 17.12.
- Anonymous access checks: `import_upsert_chunk`, `import_undo_job`, and `onyx_rate_check` are not executable by `anon`; `onyx_rate_limit` is not readable by `anon`; service-role Onyx RPC remains executable.
- The database trigger rejected an attempted write with a foreign `organization_id` inside a rolled-back probe transaction. No probe rows persisted.
- CI at prior head `bc99196751f4bae3dc39d7dfec7c4098397500a9`: TypeScript and unit/integration tests passed; repository-wide lint failed; build was skipped in that run. A follow-up change makes build run even when the repository-wide lint step reports its existing debt, and adds focused lint of the security changes.
- Vercel preview for `bc99196751f4bae3dc39d7dfec7c4098397500a9` was READY.

## Data state — no fixtures or demo rows

- Profiles: 1
- Products: 0
- Categories: 0
- Product prices: 0
- Orders: 0
- Import jobs: 0
- Restore points: 0
- AI stock snapshot rows: 0

No fake catalogue, orders, stock or financial records were created.

## Open blockers

1. Full repository lint has extensive pre-existing debt (8,134 findings on the last run; mostly formatting and `no-explicit-any`). It remains visible and is not silently disabled.
2. A real two-organization end-to-end test remains blocked because only one organization is provisioned. The attempted cross-org test write was correctly rejected by the DB trigger.
3. The commercial backup is not available in the project; no real import or restore was performed.
4. Recovery Drill was not run because the dedicated source URL, disposable restore URL and artifact encryption secret are not configured. The manual workflow must not be run against production as its restore target.
5. Supabase leaked-password protection remains disabled in the current free project settings; do not upgrade or add paid services under the zero-budget constraint.
6. Owner login and complete browser journey (admin, customer, checkout) still require browser-side verification with the account owner. No password or OTP was requested or stored.
7. The PR remains draft and separate from `main`; production release is not authorized.

## Next actions

- Verify the migration filenames and run CI on the new exact SHA.
- Review any new lint/build results; do not treat a skipped or blocked step as success.
- Obtain the authorized commercial export and perform a controlled preview restore to a disposable target only.
- Complete real two-tenant access-denial evidence and browser journeys before considering release.
