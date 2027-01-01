-- Finalize order approval atomically.
-- The server validates the manager, order ownership/tenant, complete line payload,
-- recalculates invoice totals, and performs the stock transition in the same transaction.
BEGIN;

CREATE OR REPLACE FUNCTION public.admin_confirm_order(
  _order_id uuid,
  _approved_items jsonb
)
RETURNS TABLE(order_id uuid, order_code text, total numeric)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _actor uuid := auth.uid();
  _order public.orders%ROWTYPE;
  _line record;
  _line_count integer;
  _payload_count integer;
  _distinct_count integer;
  _updated integer := 0;
  _total numeric(14,2);
BEGIN
  IF _actor IS NULL OR NOT public.can_manage_orders(_actor) THEN
    RAISE EXCEPTION 'unauthorized_order_confirmation'
      USING ERRCODE = '42501';
  END IF;

  IF _approved_items IS NULL OR jsonb_typeof(_approved_items) <> 'array' THEN
    RAISE EXCEPTION 'approved_items_must_be_array'
      USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO _order
  FROM public.orders o
  WHERE o.id = _order_id
    AND o.organization_id = public.current_org_id()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'order_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF _order.status::text NOT IN ('pending', 'reviewing') THEN
    RAISE EXCEPTION 'order_not_editable_for_confirmation'
      USING ERRCODE = '23514';
  END IF;

  IF COALESCE(_order.stock_deducted, false) THEN
    RAISE EXCEPTION 'order_stock_already_deducted'
      USING ERRCODE = '23514';
  END IF;

  SELECT COUNT(*)::integer
    INTO _line_count
  FROM public.order_items oi
  WHERE oi.order_id = _order_id;

  SELECT
    COUNT(*)::integer,
    COUNT(DISTINCT x.item_id)::integer
    INTO _payload_count, _distinct_count
  FROM (
    SELECT (value->>'id')::uuid AS item_id
    FROM jsonb_array_elements(_approved_items)
  ) x;

  IF _payload_count <> _line_count OR _distinct_count <> _line_count THEN
    RAISE EXCEPTION 'approved_items_must_cover_each_order_line_once'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_approved_items) AS x(value)
    WHERE NOT (x.value ? 'id')
       OR NOT (x.value ? 'approved_quantity')
       OR NOT (x.value ? 'unit_price')
       OR (x.value->>'approved_quantity') !~ '^[0-9]+$'
       OR (x.value->>'unit_price') !~ '^[0-9]+([.][0-9]{1,2})?$'
  ) THEN
    RAISE EXCEPTION 'approved_item_value_invalid'
      USING ERRCODE = '22023';
  END IF;

  FOR _line IN
    SELECT
      (x.value->>'id')::uuid AS item_id,
      (x.value->>'approved_quantity')::integer AS approved_quantity,
      (x.value->>'unit_price')::numeric(12,2) AS unit_price
    FROM jsonb_array_elements(_approved_items) AS x(value)
  LOOP
    IF _line.approved_quantity < 0 OR _line.unit_price < 0 THEN
      RAISE EXCEPTION 'approved_item_value_out_of_range'
        USING ERRCODE = '22023';
    END IF;

    UPDATE public.order_items oi
       SET approved_quantity = _line.approved_quantity,
           unit_price = _line.unit_price
     WHERE oi.id = _line.item_id
       AND oi.order_id = _order_id;

    GET DIAGNOSTICS _updated = ROW_COUNT;
    IF _updated <> 1 THEN
      RAISE EXCEPTION 'approved_item_not_part_of_order'
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  SELECT COALESCE(SUM(oi.line_total), 0)::numeric(14,2)
    INTO _total
  FROM public.order_items oi
  WHERE oi.order_id = _order_id;

  IF NOT EXISTS (
    SELECT 1 FROM public.order_items oi
    WHERE oi.order_id = _order_id
      AND oi.product_id IS NOT NULL
      AND COALESCE(oi.approved_quantity, oi.quantity) > 0
  ) THEN
    RAISE EXCEPTION 'order_has_no_approved_stock_items'
      USING ERRCODE = '23514';
  END IF;

  -- The BEFORE status trigger atomically validates and deducts stock.
  UPDATE public.orders o
     SET status = 'confirmed',
         total = _total,
         updated_at = now()
   WHERE o.id = _order_id
     AND o.organization_id = public.current_org_id();

  -- Keep a canonical invoice snapshot in this same transaction.
  PERFORM public.rebuild_invoice_snapshot(_order_id);

  INSERT INTO public.audit_logs (actor_id, action, entity, entity_id, meta)
  VALUES (
    _actor,
    'order_confirmed_atomically',
    'order',
    _order_id::text,
    jsonb_build_object(
      'order_code', _order.order_code,
      'line_count', _line_count,
      'total', _total,
      'stock_transition', 'atomic'
    )
  );

  RETURN QUERY
  SELECT o.id, o.order_code, o.total
  FROM public.orders o
  WHERE o.id = _order_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.admin_confirm_order(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_confirm_order(uuid, jsonb) TO authenticated, service_role;

DO $assert$
BEGIN
  IF has_function_privilege('anon', 'public.admin_confirm_order(uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon_must_not_execute_admin_confirm_order';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.admin_confirm_order(uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated_manager_rpc_grant_missing';
  END IF;
END;
$assert$;

COMMIT;
