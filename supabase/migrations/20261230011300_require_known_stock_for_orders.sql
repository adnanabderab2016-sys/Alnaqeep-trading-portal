BEGIN;

-- Product order creation must trust stock only when it is explicitly known.
CREATE OR REPLACE FUNCTION public.create_order(_items jsonb, _notes text DEFAULT NULL::text)
RETURNS TABLE(order_id uuid, order_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid UUID := auth.uid();
  _tier customer_tier;
  _approved BOOLEAN;
  _total NUMERIC(14,2) := 0;
  _new_order_id UUID;
  _new_order_code TEXT;
  _recent_count INT;
  _item JSONB;
  _pid UUID;
  _qty INT;
  _price NUMERIC(12,2);
  _prod RECORD;
  _price_snap JSONB := '[]'::jsonb;
  _previous_internal_flag text;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized';
  END IF;

  SELECT p.tier, p.is_approved
    INTO _tier, _approved
  FROM public.profiles p
  WHERE p.id = _uid;

  IF NOT COALESCE(_approved, false) THEN
    RAISE EXCEPTION 'account_not_approved';
  END IF;

  IF public.current_org_id() IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned';
  END IF;

  SELECT COUNT(*)
    INTO _recent_count
  FROM public.orders o
  WHERE o.user_id = _uid
    AND o.organization_id = public.current_org_id()
    AND o.created_at > now() - interval '2 minutes';

  IF _recent_count >= 3 THEN
    RAISE EXCEPTION 'duplicate_order_rate_limit';
  END IF;

  IF _items IS NULL
     OR jsonb_typeof(_items) <> 'array'
     OR jsonb_array_length(_items) = 0 THEN
    RAISE EXCEPTION 'empty_order';
  END IF;

  INSERT INTO public.orders (user_id, tier, total, notes, status)
  VALUES (_uid, _tier, 0, _notes, 'pending')
  RETURNING public.orders.id, public.orders.order_code
    INTO _new_order_id, _new_order_code;

  FOR _item IN SELECT * FROM jsonb_array_elements(_items) LOOP
    _pid := (_item->>'product_id')::uuid;
    _qty := FLOOR(COALESCE((_item->>'quantity')::numeric, 0))::int;

    IF _qty IS NULL OR _qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    -- SECURITY DEFINER bypasses RLS: enforce tenant, active/visible state,
    -- trusted stock, and lock the catalogue row for this transaction.
    SELECT p.id, p.name, p.unit, p.sku, p.barcode, p.is_active,
           p.stock_known, p.deleted_at
      INTO _prod
    FROM public.products p
    WHERE p.id = _pid
      AND p.organization_id = public.current_org_id()
      AND p.is_customer_visible IS TRUE
      AND p.is_active IS TRUE
      AND p.stock_known IS TRUE
      AND p.deleted_at IS NULL
    FOR SHARE;

    IF _prod.id IS NULL THEN
      RAISE EXCEPTION 'product_unavailable_or_stock_unknown';
    END IF;

    -- Read only a positive approved price for this customer's tier and tenant.
    SELECT pp.price
      INTO _price
    FROM public.product_prices pp
    WHERE pp.product_id = _pid
      AND pp.tier = _tier
      AND pp.organization_id = public.current_org_id()
    FOR SHARE;

    IF _price IS NULL OR _price <= 0 THEN
      RAISE EXCEPTION 'price_missing_or_invalid';
    END IF;

    INSERT INTO public.order_items (
      order_id, product_id, product_name, product_name_snapshot, item_code,
      unit_snapshot, quantity, unit_price, subtotal, discount_snapshot, tax_snapshot
    ) VALUES (
      _new_order_id, _pid, _prod.name, _prod.name,
      COALESCE(_prod.sku, _prod.barcode),
      COALESCE(_prod.unit, 'قطعة'), _qty, _price, _price * _qty, 0, 0
    );

    _total := _total + (_price * _qty);
    _price_snap := _price_snap || jsonb_build_object(
      'product_id', _pid,
      'item_code', COALESCE(_prod.sku, _prod.barcode),
      'tier', _tier,
      'unit_price', _price,
      'quantity', _qty,
      'source', 'product_prices'
    );
  END LOOP;

  _previous_internal_flag := current_setting('app.internal_order_update', true);
  PERFORM set_config('app.internal_order_update', 'on', true);

  UPDATE public.orders
     SET total = _total,
         price_snapshot = jsonb_build_object(
           'tier', _tier,
           'captured_at', now(),
           'lines', _price_snap
         )
   WHERE id = _new_order_id
     AND user_id = _uid
     AND organization_id = public.current_org_id();

  PERFORM set_config(
    'app.internal_order_update',
    COALESCE(_previous_internal_flag, 'off'),
    true
  );

  PERFORM public.rebuild_invoice_snapshot(_new_order_id);

  INSERT INTO public.order_status_history (order_id, status, note, changed_by)
  VALUES (_new_order_id, 'pending', 'تم إنشاء الطلب', _uid);

  order_id := _new_order_id;
  order_code := _new_order_code;
  RETURN NEXT;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.create_order(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_order(jsonb, text) TO authenticated, service_role;

-- The atomic stock-deduction trigger also refuses to deduct from unknown stock.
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
       AND p.stock_known IS TRUE
       AND COALESCE(p.stock, 0) >= required.qty;

    GET DIAGNOSTICS _updated = ROW_COUNT;

    IF _updated <> _expected THEN
      RAISE EXCEPTION 'insufficient_stock_or_stock_unknown_or_product_unavailable'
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

REVOKE EXECUTE ON FUNCTION public.apply_order_stock() FROM PUBLIC, anon, authenticated;

DO $assert$
DECLARE
  _create_def text;
  _stock_def text;
BEGIN
  SELECT pg_get_functiondef('public.create_order(jsonb,text)'::regprocedure)
    INTO _create_def;
  SELECT pg_get_functiondef('public.apply_order_stock()'::regprocedure)
    INTO _stock_def;

  IF position('p.stock_known IS TRUE' IN _create_def) = 0 THEN
    RAISE EXCEPTION 'create_order_must_require_known_stock';
  END IF;
  IF position('p.stock_known IS TRUE' IN _stock_def) = 0 THEN
    RAISE EXCEPTION 'apply_order_stock_must_require_known_stock';
  END IF;
  IF has_function_privilege('anon', 'public.create_order(jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon_must_not_execute_create_order';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.create_order(jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated_create_order_grant_missing';
  END IF;
  IF has_function_privilege('authenticated', 'public.apply_order_stock()', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated_must_not_execute_apply_order_stock';
  END IF;
END;
$assert$;

COMMIT;
