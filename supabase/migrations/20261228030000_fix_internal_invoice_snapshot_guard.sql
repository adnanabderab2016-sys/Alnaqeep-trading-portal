-- Allow only the trusted invoice recomputation path to update protected
-- order-header snapshot fields while preserving all customer-facing checks.
CREATE OR REPLACE FUNCTION public.guard_customer_order_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- This transaction-local flag is set only inside the trusted invoice
  -- snapshot SECURITY DEFINER function; it is never supplied by the client.
  IF current_setting('app.internal_order_update', true) = 'on' THEN
    RETURN NEW;
  END IF;

  -- Server-side jobs and authorized order managers retain the existing path.
  IF auth.uid() IS NULL
     OR public.can_manage_orders(auth.uid())
     OR public.is_admin_any(auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION 'forbidden: not order owner' USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.order_number IS DISTINCT FROM OLD.order_number
     OR NEW.order_code IS DISTINCT FROM OLD.order_code
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.total IS DISTINCT FROM OLD.total
     OR NEW.tier IS DISTINCT FROM OLD.tier
     OR NEW.notes IS DISTINCT FROM OLD.notes
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
     OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason
     OR NEW.received_at IS DISTINCT FROM OLD.received_at
     OR NEW.admin_read_at IS DISTINCT FROM OLD.admin_read_at
     OR NEW.admin_read_by IS DISTINCT FROM OLD.admin_read_by
     OR NEW.items_modified IS DISTINCT FROM OLD.items_modified
     OR NEW.statement IS DISTINCT FROM OLD.statement
     OR NEW.stock_deducted IS DISTINCT FROM OLD.stock_deducted
     OR NEW.price_snapshot IS DISTINCT FROM OLD.price_snapshot
     OR NEW.invoice_snapshot IS DISTINCT FROM OLD.invoice_snapshot
     OR NEW.last_admin_edit_at IS DISTINCT FROM OLD.last_admin_edit_at
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
  THEN
    RAISE EXCEPTION 'forbidden: customers may only update rating and feedback'
      USING ERRCODE = '42501';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rebuild_invoice_snapshot(_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _snap JSONB;
  _total NUMERIC(14,2);
  _previous_internal_flag text;
BEGIN
  SELECT COALESCE(SUM(oi.line_total), 0),
         jsonb_build_object(
           'generated_at', now(),
           'lines', COALESCE(jsonb_agg(jsonb_build_object(
             'order_item_id', oi.id,
             'product_id', oi.product_id,
             'item_code', oi.item_code,
             'product_name_snapshot', oi.product_name_snapshot,
             'unit_snapshot', oi.unit_snapshot,
             'quantity', oi.quantity,
             'approved_quantity', oi.approved_quantity,
             'unit_price_snapshot', oi.unit_price,
             'discount_snapshot', oi.discount_snapshot,
             'tax_snapshot', oi.tax_snapshot,
             'line_total', oi.line_total
           ) ORDER BY oi.id), '[]'::jsonb))
    INTO _total, _snap
  FROM public.order_items oi
  WHERE oi.order_id = _order_id;

  _snap := _snap || jsonb_build_object(
    'grand_total', _total,
    'lines_count', jsonb_array_length(_snap->'lines')
  );

  _previous_internal_flag := current_setting('app.internal_order_update', true);
  PERFORM set_config('app.internal_order_update', 'on', true);

  UPDATE public.orders o
     SET invoice_snapshot = _snap,
         total = _total,
         updated_at = now()
   WHERE o.id = _order_id;

  PERFORM set_config(
    'app.internal_order_update',
    COALESCE(_previous_internal_flag, 'off'),
    true
  );

  RETURN _snap;
END;
$function$;

-- Trigger functions are already attached to existing triggers. PostgreSQL
-- checks EXECUTE when the trigger is created, not when the trigger fires;
-- remove the ability to call the trigger functions directly via PostgREST RPC.
DO $$
DECLARE
  target_fn record;
  revoked_count integer := 0;
BEGIN
  FOR target_fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND p.prorettype = 'trigger'::regtype
      AND EXISTS (
        SELECT 1 FROM pg_trigger t
        WHERE t.tgfoid = p.oid AND NOT t.tgisinternal
      )
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated',
      target_fn.signature
    );
    revoked_count := revoked_count + 1;
  END LOOP;

  RAISE NOTICE 'Revoked direct EXECUTE on % attached SECURITY DEFINER trigger functions',
    revoked_count;
END;
$$;

-- Internal-only function called from the trigger and create_order workflow.
REVOKE EXECUTE ON FUNCTION public.rebuild_invoice_snapshot(uuid)
  FROM PUBLIC, anon, authenticated;
