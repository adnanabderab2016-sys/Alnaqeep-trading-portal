-- Keep order creation fully server-authoritative while respecting tenant
-- and customer-visible catalogue constraints despite SECURITY DEFINER.
CREATE OR REPLACE FUNCTION public.create_order(_items jsonb, _notes text DEFAULT NULL::text)
RETURNS TABLE(order_id uuid, order_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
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

    -- SECURITY DEFINER bypasses RLS: explicitly enforce tenant and customer
    -- visibility, and lock the catalogue row for the order transaction.
    SELECT p.id, p.name, p.unit, p.sku, p.barcode, p.is_active, p.deleted_at
      INTO _prod
    FROM public.products p
    WHERE p.id = _pid
      AND p.organization_id = public.current_org_id()
      AND p.is_customer_visible IS TRUE
      AND p.is_active IS TRUE
      AND p.deleted_at IS NULL
    FOR SHARE;

    IF _prod.id IS NULL THEN
      RAISE EXCEPTION 'product_unavailable';
    END IF;

    -- Read only the approved price for this customer's tier and tenant.
    SELECT pp.price
      INTO _price
    FROM public.product_prices pp
    WHERE pp.product_id = _pid
      AND pp.tier = _tier
      AND pp.organization_id = public.current_org_id()
    FOR SHARE;

    IF _price IS NULL THEN
      RAISE EXCEPTION 'price_missing';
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

  -- Only this server-owned transaction may update protected order snapshots.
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
