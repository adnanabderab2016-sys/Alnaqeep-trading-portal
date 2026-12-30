\set ON_ERROR_STOP on
SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
SET request.jwt.claim.role = 'authenticated';
SET app.test_org = 'default';

DO $pricing_test$
DECLARE
  _order_id uuid;
  _total numeric(14,2);
  _snapshot jsonb;
  _fallback_count integer;
  _override_count integer;
  _product_base_a uuid := '11111111-1111-4111-8111-111111111112';
  _product_override uuid := '11111111-1111-4111-8111-111111111113';
  _product_base_c uuid := '11111111-1111-4111-8111-111111111114';
  _product_zero_override uuid := '11111111-1111-4111-8111-111111111115';
  _product_other_org uuid := '11111111-1111-4111-8111-111111111116';
BEGIN
  INSERT INTO public.profiles(id, tier, is_approved, organization_id)
  VALUES (
    '11111111-1111-4111-8111-111111111111',
    'retail',
    true,
    'default'
  )
  ON CONFLICT (id) DO UPDATE
    SET tier = EXCLUDED.tier,
        is_approved = EXCLUDED.is_approved,
        organization_id = EXCLUDED.organization_id;

  INSERT INTO public.products(
    id, sku, name, organization_id, unit, is_active, stock_known, is_customer_visible
  ) VALUES
    (_product_base_a, 'PRICE-BASE-A', 'Base fallback A', 'default', 'كيس', true, true, true),
    (_product_override, 'PRICE-OVERRIDE-B', 'Tier override B', 'default', 'كيس', true, true, true),
    (_product_base_c, 'PRICE-BASE-C', 'Base fallback C', 'default', 'كيس', true, true, true),
    (_product_zero_override, 'PRICE-ZERO-D', 'Invalid tier override', 'default', 'كيس', true, true, true),
    (_product_other_org, 'PRICE-OTHER-ORG', 'Foreign tenant item', 'other-org', 'كيس', true, true, true);

  INSERT INTO public.product_prices(product_id, tier, price, organization_id)
  VALUES
    (_product_base_a, 'wholesale_wholesale', 1000, 'default'),
    (_product_override, 'wholesale_wholesale', 2000, 'default'),
    (_product_override, 'retail', 1500, 'default'),
    (_product_base_c, 'wholesale_wholesale', 1200, 'default'),
    (_product_zero_override, 'wholesale_wholesale', 3000, 'default'),
    (_product_zero_override, 'retail', 0, 'default'),
    (_product_other_org, 'wholesale_wholesale', 900, 'other-org');

  SELECT created.order_id
    INTO _order_id
  FROM public.create_order(
    jsonb_build_array(
      jsonb_build_object('product_id', _product_base_a, 'quantity', 1),
      jsonb_build_object('product_id', _product_override, 'quantity', 1),
      jsonb_build_object('product_id', _product_base_c, 'quantity', 1)
    ),
    'base price fallback integration test'
  ) AS created;

  SELECT total, price_snapshot
    INTO _total, _snapshot
  FROM public.orders
  WHERE id = _order_id
    AND organization_id = 'default';

  IF _total <> 3700 THEN
    RAISE EXCEPTION 'unexpected_customer_order_total: %', _total;
  END IF;

  SELECT COUNT(*) INTO _fallback_count
  FROM jsonb_array_elements(_snapshot->'lines') AS line(item)
  WHERE item->>'source' = 'base_price_fallback'
    AND item->>'source_tier' = 'wholesale_wholesale';

  SELECT COUNT(*) INTO _override_count
  FROM jsonb_array_elements(_snapshot->'lines') AS line(item)
  WHERE item->>'product_id' = _product_override::text
    AND item->>'source' = 'product_prices'
    AND item->>'source_tier' = 'retail';

  IF _fallback_count <> 2 OR _override_count <> 1 THEN
    RAISE EXCEPTION 'per_line_price_source_snapshot_incorrect: %', _snapshot;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.order_items
    WHERE order_id = _order_id
      AND product_id = _product_override
      AND unit_price = 1500
  ) THEN
    RAISE EXCEPTION 'explicit_customer_tier_override_not_applied';
  END IF;

  BEGIN
    PERFORM * FROM public.create_order(
      jsonb_build_array(jsonb_build_object('product_id', _product_zero_override, 'quantity', 1)),
      'invalid tier override must reject'
    );
    RAISE EXCEPTION 'invalid_tier_override_was_allowed_to_fallback';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'price_missing_or_invalid' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM * FROM public.create_order(
      jsonb_build_array(jsonb_build_object('product_id', _product_other_org, 'quantity', 1)),
      'cross organization product must reject'
    );
    RAISE EXCEPTION 'cross_organization_product_was_allowed';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'product_unavailable_or_stock_unknown' THEN RAISE; END IF;
  END;

  IF (SELECT COUNT(*) FROM public.orders WHERE user_id = auth.uid()) <> 1 THEN
    RAISE EXCEPTION 'failed_customer_order_attempt_left_partial_order';
  END IF;
END;
$pricing_test$;

SELECT
  'PASS: explicit customer tier overrides, base-price fallback, per-line provenance, invalid overrides, and tenant isolation'
  AS verification;
