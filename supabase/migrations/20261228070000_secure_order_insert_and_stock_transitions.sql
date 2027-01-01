-- Secure order creation and stock accounting.
-- All customer orders must pass through public.create_order(), which derives prices
-- from the server-owned product_prices table and enforces tenant/customer rules.
BEGIN;

REVOKE INSERT ON TABLE public.orders, public.order_items FROM anon, authenticated;
DROP POLICY IF EXISTS "own orders insert" ON public.orders;
DROP POLICY IF EXISTS "insert own order items" ON public.order_items;

-- Order lines become immutable once they have left the editable pending/reviewing stage
-- or any stock has been deducted. This prevents changing quantities/prices after stock
-- movements have already been applied.
CREATE OR REPLACE FUNCTION public.guard_order_item_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _order_id uuid;
  _status text;
  _stock_deducted boolean;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.order_id IS DISTINCT FROM OLD.order_id THEN
    RAISE EXCEPTION 'order_item_reparent_blocked'
      USING ERRCODE = '42501';
  END IF;

  _order_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;

  SELECT o.status::text, COALESCE(o.stock_deducted, false)
    INTO _status, _stock_deducted
  FROM public.orders o
  WHERE o.id = _order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found';
  END IF;

  IF _stock_deducted OR _status NOT IN ('pending', 'reviewing') THEN
    RAISE EXCEPTION 'order_items_locked_for_status'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_order_item_mutation ON public.order_items;
CREATE TRIGGER trg_guard_order_item_mutation
BEFORE UPDATE OR DELETE ON public.order_items
FOR EACH ROW EXECUTE FUNCTION public.guard_order_item_mutation();

-- Stock movements are atomic and fail closed:
-- * Confirming an order deducts the full approved quantity only if every SKU has enough stock.
-- * Returning a not-yet-dispatched order to pending/reviewing, or cancelling it, restores stock.
-- * Once dispatched/delivered, direct status rollback is blocked; use the proper returns workflow.
CREATE OR REPLACE FUNCTION public.apply_order_stock()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _expected integer := 0;
  _updated integer := 0;
BEGIN
  IF OLD.status::text = 'out_for_delivery'
     AND NEW.status::text IS DISTINCT FROM 'delivered' THEN
    RAISE EXCEPTION 'order_already_dispatched_use_return_flow'
      USING ERRCODE = '23514';
  END IF;

  IF OLD.status::text = 'delivered'
     AND NEW.status::text IS DISTINCT FROM 'delivered' THEN
    RAISE EXCEPTION 'delivered_order_requires_return_workflow'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.status::text = 'confirmed'
     AND NOT COALESCE(OLD.stock_deducted, false) THEN

    SELECT COUNT(*)::integer
      INTO _expected
    FROM (
      SELECT oi.product_id
      FROM public.order_items oi
      WHERE oi.order_id = NEW.id
        AND oi.product_id IS NOT NULL
      GROUP BY oi.product_id
      HAVING SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0)) > 0
    ) required_products;

    IF _expected = 0 THEN
      RAISE EXCEPTION 'order_has_no_stock_items'
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.products p
       SET stock = COALESCE(p.stock, 0) - required.qty,
           updated_at = now()
      FROM (
        SELECT oi.product_id,
               SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0))::integer AS qty
        FROM public.order_items oi
        WHERE oi.order_id = NEW.id
          AND oi.product_id IS NOT NULL
        GROUP BY oi.product_id
        HAVING SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0)) > 0
      ) required
     WHERE p.id = required.product_id
       AND p.organization_id = NEW.organization_id
       AND COALESCE(p.stock, 0) >= required.qty;

    GET DIAGNOSTICS _updated = ROW_COUNT;

    IF _updated <> _expected THEN
      RAISE EXCEPTION 'insufficient_stock_or_product_unavailable'
        USING ERRCODE = '23514';
    END IF;

    NEW.stock_deducted := true;

  ELSIF COALESCE(OLD.stock_deducted, false)
        AND NEW.status::text IN ('pending', 'reviewing', 'cancelled')
        AND NEW.status::text IS DISTINCT FROM OLD.status::text THEN

    SELECT COUNT(*)::integer
      INTO _expected
    FROM (
      SELECT oi.product_id
      FROM public.order_items oi
      WHERE oi.order_id = NEW.id
        AND oi.product_id IS NOT NULL
      GROUP BY oi.product_id
      HAVING SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0)) > 0
    ) required_products;

    IF _expected = 0 THEN
      RAISE EXCEPTION 'order_stock_restore_missing_items'
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.products p
       SET stock = COALESCE(p.stock, 0) + required.qty,
           updated_at = now()
      FROM (
        SELECT oi.product_id,
               SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0))::integer AS qty
        FROM public.order_items oi
        WHERE oi.order_id = NEW.id
          AND oi.product_id IS NOT NULL
        GROUP BY oi.product_id
        HAVING SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0)) > 0
      ) required
     WHERE p.id = required.product_id
       AND p.organization_id = NEW.organization_id;

    GET DIAGNOSTICS _updated = ROW_COUNT;

    IF _updated <> _expected THEN
      RAISE EXCEPTION 'order_stock_restore_failed'
        USING ERRCODE = '23514';
    END IF;

    NEW.stock_deducted := false;
  END IF;

  RETURN NEW;
END;
$function$;

-- Trigger functions are invoked by PostgreSQL's trigger machinery, not as RPC endpoints.
REVOKE EXECUTE ON FUNCTION public.guard_order_item_mutation() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.apply_order_stock() FROM PUBLIC, anon, authenticated;

DO $assert$
BEGIN
  IF has_table_privilege('anon', 'public.orders', 'INSERT')
     OR has_table_privilege('authenticated', 'public.orders', 'INSERT') THEN
    RAISE EXCEPTION 'direct_orders_insert_still_granted';
  END IF;

  IF has_table_privilege('anon', 'public.order_items', 'INSERT')
     OR has_table_privilege('authenticated', 'public.order_items', 'INSERT') THEN
    RAISE EXCEPTION 'direct_order_items_insert_still_granted';
  END IF;

  IF NOT has_table_privilege('service_role', 'public.orders', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.order_items', 'INSERT') THEN
    RAISE EXCEPTION 'service_role_order_insert_missing';
  END IF;

  IF NOT has_function_privilege('authenticated', 'public.create_order(jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'secure_create_order_rpc_not_granted';
  END IF;
END;
$assert$;

COMMIT;
