-- Enforce tenant boundaries in every existing permissive policy on the
-- tables that previously had a broad PUBLIC org_isolation policy.
-- PostgreSQL permissive policies combine with OR; wrapping every policy with
-- organization_id prevents role/owner filters from being bypassed by a second
-- broad policy.
DO $$
DECLARE
  p record;
  using_sql text;
  check_sql text;
  statement text;
BEGIN
  FOR p IN
    SELECT pol.tablename, pol.policyname, pol.qual, pol.with_check
    FROM pg_policies pol
    WHERE pol.schemaname = 'public'
      AND pol.policyname <> 'org_isolation'
      AND EXISTS (
        SELECT 1 FROM pg_policies org_pol
        WHERE org_pol.schemaname = pol.schemaname
          AND org_pol.tablename = pol.tablename
          AND org_pol.policyname = 'org_isolation'
      )
  LOOP
    using_sql := CASE
      WHEN p.qual IS NULL THEN ''
      ELSE format(
        ' USING ((organization_id = public.current_org_id()) AND (%s))',
        p.qual
      )
    END;
    check_sql := CASE
      WHEN p.with_check IS NULL THEN ''
      ELSE format(
        ' WITH CHECK ((organization_id = public.current_org_id()) AND (%s))',
        p.with_check
      )
    END;

    statement := format(
      'ALTER POLICY %I ON public.%I%s%s',
      p.policyname,
      p.tablename,
      using_sql,
      check_sql
    );
    EXECUTE statement;
  END LOOP;

  FOR p IN
    SELECT DISTINCT tablename
    FROM pg_policies
    WHERE schemaname = 'public'
      AND policyname = 'org_isolation'
  LOOP
    EXECUTE format(
      'DROP POLICY IF EXISTS org_isolation ON public.%I',
      p.tablename
    );
  END LOOP;
END;
$$;

-- Public catalogue reads are tenant-scoped and customers only see sellable
-- products. Staff may see disabled/hidden catalogue entries in their tenant.
ALTER POLICY "auth read categories"
  ON public.categories
  USING (organization_id = public.current_org_id());

ALTER POLICY "auth read products"
  ON public.products
  USING (
    organization_id = public.current_org_id()
    AND (
      public.is_staff(auth.uid())
      OR (
        is_active IS TRUE
        AND deleted_at IS NULL
        AND is_customer_visible IS TRUE
      )
    )
  );

-- Promotional items must belong to a visible, active product in this tenant
-- and must not be expired; staff can still inspect their tenant's offer rows.
ALTER POLICY "offer_items read"
  ON public.offer_items
  USING (
    organization_id = public.current_org_id()
    AND (
      public.is_staff(auth.uid())
      OR (
        (expires_at IS NULL OR expires_at > now())
        AND EXISTS (
          SELECT 1
          FROM public.products p
          WHERE p.id = offer_items.product_id
            AND p.organization_id = public.current_org_id()
            AND p.is_active IS TRUE
            AND p.deleted_at IS NULL
            AND p.is_customer_visible IS TRUE
        )
      )
    )
  );

-- These analytics functions must execute under the caller so source-table RLS
-- and the tenant-scoped admin/staff policies remain effective.
ALTER FUNCTION public.ai_cashiers_summary() SECURITY INVOKER;
ALTER FUNCTION public.ai_customer_receivables_aging() SECURITY INVOKER;
ALTER FUNCTION public.ai_inventory_turnover(integer) SECURITY INVOKER;
ALTER FUNCTION public.ai_liquidity_kpis() SECURITY INVOKER;
ALTER FUNCTION public.ai_low_stock(integer) SECURITY INVOKER;
ALTER FUNCTION public.ai_sales_summary(integer) SECURITY INVOKER;
ALTER FUNCTION public.ai_upcoming_obligations() SECURITY INVOKER;
ALTER FUNCTION public.ai_quota_status(text) SECURITY INVOKER;

-- Product search must be constrained by products RLS, and pg_trgm now lives
-- in the extensions schema.
ALTER FUNCTION public.search_products(text) SECURITY INVOKER;
ALTER FUNCTION public.search_products(text)
  SET search_path TO public, extensions, pg_temp;

-- Internal accounting/AI usage, snapshot-refresh, idempotency, invoice-snapshot
-- and outbox maintenance RPCs are server/worker operations, not browser RPCs.
REVOKE EXECUTE ON FUNCTION public.ai_record_usage(text,text,integer,integer,numeric,integer,text,text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.ai_refresh_snapshots_if_dirty(boolean,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.refresh_ai_snapshots_from_ops() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.run_ai_rule_engine(text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rebuild_invoice_snapshot(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.purge_restore_points() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.idempotency_begin(text,text,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.idempotency_complete(text,text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.idempotency_fail(text,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.outbox_claim(text,integer,integer,text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.outbox_ack(uuid,text,jsonb) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.outbox_emit(text,text,text,jsonb,integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.outbox_fail(uuid,text,integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.outbox_recover_stuck() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.outbox_stats() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.security_definer_audit() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.ai_record_usage(text,text,integer,integer,numeric,integer,text,text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_refresh_snapshots_if_dirty(boolean,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.refresh_ai_snapshots_from_ops() TO service_role;
GRANT EXECUTE ON FUNCTION public.run_ai_rule_engine(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rebuild_invoice_snapshot(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.purge_restore_points() TO service_role;
GRANT EXECUTE ON FUNCTION public.idempotency_begin(text,text,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.idempotency_complete(text,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.idempotency_fail(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_claim(text,integer,integer,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_ack(uuid,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_emit(text,text,text,jsonb,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_fail(uuid,text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_recover_stuck() TO service_role;
GRANT EXECUTE ON FUNCTION public.outbox_stats() TO service_role;
GRANT EXECUTE ON FUNCTION public.security_definer_audit() TO service_role;
