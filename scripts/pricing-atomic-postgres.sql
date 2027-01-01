SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
SET request.jwt.claim.role = 'authenticated';
SET app.test_org = 'default';

INSERT INTO public.profiles(id, tier, is_approved, organization_id)
VALUES (
  '11111111-1111-4111-8111-111111111111',
  'wholesale_wholesale',
  true,
  'default'
)
ON CONFLICT (id) DO UPDATE SET organization_id = EXCLUDED.organization_id;

-- The atomic pricing RPC now verifies the caller's own role; seed the test
-- actor as an administrator instead of bypassing the real authorization path.
INSERT INTO public.user_roles(user_id, role)
VALUES ('11111111-1111-4111-8111-111111111111', 'admin')
ON CONFLICT (user_id, role) DO NOTHING;

INSERT INTO public.products(id, sku, name, organization_id)
VALUES
  ('10000000-0000-4000-8000-000000000001', 'PRICE-001', 'Base price item', 'default'),
  ('20000000-0000-4000-8000-000000000002', 'PRICE-002', 'Second price item', 'default'),
  ('30000000-0000-4000-8000-000000000003', 'PRICE-003', 'Locked price item', 'default'),
  ('40000000-0000-4000-8000-000000000004', 'PRICE-004', 'Atomic peer item', 'default'),
  ('50000000-0000-4000-8000-000000000005', 'PRICE-005', 'Stale preview item', 'default'),
  ('60000000-0000-4000-8000-000000000006', 'PRICE-006', 'Outbox failure item', 'default'),
  ('70000000-0000-4000-8000-000000000007', 'PRICE-007', 'Other tenant item', 'other-org'),
  ('80000000-0000-4000-8000-000000000008', 'PRICE-008', 'Invalid price item', 'default');

INSERT INTO public.product_prices(product_id, tier, price, organization_id, is_locked)
VALUES
  ('30000000-0000-4000-8000-000000000003', 'wholesale', 12, 'default', true),
  ('50000000-0000-4000-8000-000000000005', 'retail', 10, 'default', false);

DO $pricing_atomic$
DECLARE
  _applied integer;
  _replayed boolean;
  _argument_names text[];
  _price numeric;
  _error text;
  _batch_rows jsonb := '[
    {"product_id":"10000000-0000-4000-8000-000000000001","tier":"wholesale_wholesale","old_price":0,"new_price":25,"rule_id":null},
    {"product_id":"20000000-0000-4000-8000-000000000002","tier":"wholesale","old_price":0,"new_price":30,"rule_id":null}
  ]'::jsonb;
BEGIN
  SELECT p.proargnames[1:4]
    INTO _argument_names
  FROM pg_proc p
  WHERE p.oid = 'public.apply_pricing_batch(uuid,jsonb,text,text)'::regprocedure;

  IF _argument_names IS DISTINCT FROM ARRAY['_batch_id', '_rows', '_source', '_reason']::text[] THEN
    RAISE EXCEPTION 'apply_pricing_batch_postgrest_argument_names_invalid: %', _argument_names;
  END IF;

  SELECT r.applied, r.replayed
    INTO _applied, _replayed
  FROM public.apply_pricing_batch(
    'aaaaaaaa-0000-4000-8000-000000000001',
    _batch_rows,
    'postgres_fixture',
    'atomic pricing acceptance'
  ) r;

  IF _applied <> 2 OR _replayed IS TRUE THEN
    RAISE EXCEPTION 'pricing_batch_first_apply_unexpected: %, %', _applied, _replayed;
  END IF;

  IF (SELECT count(*) FROM public.price_change_log
      WHERE batch_id = 'aaaaaaaa-0000-4000-8000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'pricing_change_log_count_mismatch';
  END IF;

  IF (SELECT count(*) FROM public.pricing_test_outbox
      WHERE batch_id = 'aaaaaaaa-0000-4000-8000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'pricing_outbox_count_mismatch';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.audit_logs
    WHERE action = 'pricing_apply'
      AND entity_id = 'aaaaaaaa-0000-4000-8000-000000000001'
      AND organization_id = 'default'
  ) THEN
    RAISE EXCEPTION 'pricing_batch_audit_missing';
  END IF;

  -- An identical retry returns the original result and cannot duplicate rows.
  SELECT r.applied, r.replayed
    INTO _applied, _replayed
  FROM public.apply_pricing_batch(
    'aaaaaaaa-0000-4000-8000-000000000001',
    _batch_rows,
    'postgres_fixture',
    'atomic pricing acceptance'
  ) r;

  IF _applied <> 2 OR _replayed IS NOT TRUE THEN
    RAISE EXCEPTION 'pricing_batch_replay_not_idempotent: %, %', _applied, _replayed;
  END IF;

  IF (SELECT count(*) FROM public.price_change_log
      WHERE batch_id = 'aaaaaaaa-0000-4000-8000-000000000001') <> 2 THEN
    RAISE EXCEPTION 'pricing_replay_duplicated_change_log';
  END IF;

  BEGIN
    PERFORM * FROM public.apply_pricing_batch(
      'aaaaaaaa-0000-4000-8000-000000000001',
      '[{"product_id":"10000000-0000-4000-8000-000000000001","tier":"wholesale_wholesale","old_price":25,"new_price":26,"rule_id":null}]'::jsonb,
      'postgres_fixture',
      'different body'
    );
    RAISE EXCEPTION 'pricing_batch_key_reuse_was_allowed';
  EXCEPTION
    WHEN unique_violation THEN
      IF SQLERRM <> 'pricing_batch_id_reused_with_different_payload' THEN RAISE; END IF;
  END;

  -- A locked row in a multi-row batch must roll back the earlier unlocked row.
  BEGIN
    PERFORM * FROM public.apply_pricing_batch(
      'bbbbbbbb-0000-4000-8000-000000000002',
      '[
        {"product_id":"40000000-0000-4000-8000-000000000004","tier":"retail","old_price":0,"new_price":44,"rule_id":null},
        {"product_id":"30000000-0000-4000-8000-000000000003","tier":"wholesale","old_price":12,"new_price":13,"rule_id":null}
      ]'::jsonb,
      'postgres_fixture',
      'locked row should reject entire batch'
    );
    RAISE EXCEPTION 'pricing_locked_row_was_allowed';
  EXCEPTION
    WHEN SQLSTATE '55000' THEN
      IF SQLERRM <> 'pricing_price_locked' THEN RAISE; END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM public.product_prices
    WHERE product_id = '40000000-0000-4000-8000-000000000004'
      AND tier = 'retail'
  ) THEN
    RAISE EXCEPTION 'pricing_locked_failure_left_partial_price_write';
  END IF;

  -- A stale preview cannot overwrite a price changed by another administrator.
  BEGIN
    PERFORM * FROM public.apply_pricing_batch(
      'cccccccc-0000-4000-8000-000000000003',
      '[{"product_id":"50000000-0000-4000-8000-000000000005","tier":"retail","old_price":9,"new_price":11,"rule_id":null}]'::jsonb,
      'postgres_fixture',
      'stale preview'
    );
    RAISE EXCEPTION 'pricing_stale_preview_was_allowed';
  EXCEPTION
    WHEN SQLSTATE '40001' THEN
      IF SQLERRM <> 'pricing_stale_preview' THEN RAISE; END IF;
  END;

  -- The price-change outbox trigger is part of the same transaction.
  PERFORM set_config(
    'app.test_outbox_failure_product',
    '60000000-0000-4000-8000-000000000006',
    true
  );
  BEGIN
    PERFORM * FROM public.apply_pricing_batch(
      'dddddddd-0000-4000-8000-000000000004',
      '[{"product_id":"60000000-0000-4000-8000-000000000006","tier":"retail","old_price":0,"new_price":66,"rule_id":null}]'::jsonb,
      'postgres_fixture',
      'outbox failure'
    );
    RAISE EXCEPTION 'pricing_outbox_failure_was_ignored';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'test_price_outbox_failure' THEN RAISE; END IF;
  END;
  PERFORM set_config('app.test_outbox_failure_product', '', true);

  IF EXISTS (
    SELECT 1 FROM public.product_prices
    WHERE product_id = '60000000-0000-4000-8000-000000000006'
      AND tier = 'retail'
  ) THEN
    RAISE EXCEPTION 'pricing_outbox_failure_left_price_write';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.pricing_apply_batches
    WHERE batch_id = 'dddddddd-0000-4000-8000-000000000004'
  ) THEN
    RAISE EXCEPTION 'pricing_outbox_failure_left_idempotency_record';
  END IF;

  -- Tenant A cannot price an item owned by tenant B.
  BEGIN
    PERFORM * FROM public.apply_pricing_batch(
      'eeeeeeee-0000-4000-8000-000000000005',
      '[{"product_id":"70000000-0000-4000-8000-000000000007","tier":"retail","old_price":0,"new_price":77,"rule_id":null}]'::jsonb,
      'postgres_fixture',
      'cross tenant'
    );
    RAISE EXCEPTION 'pricing_cross_tenant_product_was_allowed';
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN
      IF SQLERRM <> 'pricing_product_not_found_or_wrong_organization' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM * FROM public.apply_pricing_batch(
      'ffffffff-0000-4000-8000-000000000006',
      '[{"product_id":"80000000-0000-4000-8000-000000000008","tier":"retail","old_price":0,"new_price":0,"rule_id":null}]'::jsonb,
      'postgres_fixture',
      'zero price'
    );
    RAISE EXCEPTION 'pricing_zero_sale_price_was_allowed';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN
      IF SQLERRM <> 'pricing_value_invalid' THEN RAISE; END IF;
  END;

  IF has_function_privilege(
    'anon',
    'public.apply_pricing_batch(uuid,jsonb,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'anon_can_execute_apply_pricing_batch';
  END IF;

  IF NOT has_function_privilege(
    'authenticated',
    'public.apply_pricing_batch(uuid,jsonb,text,text)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated_apply_pricing_batch_grant_missing';
  END IF;

  IF has_table_privilege('authenticated', 'public.pricing_apply_batches', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated_can_read_internal_pricing_batch_table';
  END IF;

  -- Import mode omits old_price: the RPC locks the product/price row and
  -- records the real database value without requiring a client-side pre-read.
  SELECT r.applied, r.replayed
    INTO _applied, _replayed
  FROM public.apply_pricing_batch(
    '99999999-0000-4000-8000-000000000009',
    '[{"product_id":"80000000-0000-4000-8000-000000000008","tier":"retail","new_price":80}]'::jsonb,
    'import',
    'atomic import price baseline test'
  ) r;
  IF _applied <> 1 OR _replayed IS TRUE THEN
    RAISE EXCEPTION 'pricing_import_without_old_price_failed: %, %', _applied, _replayed;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.price_change_log
    WHERE batch_id = '99999999-0000-4000-8000-000000000009'
      AND old_price = 0 AND new_price = 80 AND source = 'import'
  ) THEN
    RAISE EXCEPTION 'pricing_import_old_price_baseline_not_logged';
  END IF;

  -- A later import update records the currently locked database price as old_price.
  SELECT r.applied, r.replayed
    INTO _applied, _replayed
  FROM public.apply_pricing_batch(
    '99999999-0000-4000-8000-000000000010',
    '[{"product_id":"80000000-0000-4000-8000-000000000008","tier":"retail","new_price":84}]'::jsonb,
    'import',
    'atomic import price baseline test'
  ) r;
  IF _applied <> 1 OR _replayed IS TRUE THEN
    RAISE EXCEPTION 'pricing_import_existing_price_update_failed: %, %', _applied, _replayed;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.price_change_log
    WHERE batch_id = '99999999-0000-4000-8000-000000000010'
      AND old_price = 80 AND new_price = 84 AND source = 'import'
  ) THEN
    RAISE EXCEPTION 'pricing_import_existing_old_price_not_logged';
  END IF;

  -- Exact retry returns the committed batch and does not add another change log.
  SELECT r.applied, r.replayed
    INTO _applied, _replayed
  FROM public.apply_pricing_batch(
    '99999999-0000-4000-8000-000000000010',
    '[{"product_id":"80000000-0000-4000-8000-000000000008","tier":"retail","new_price":84}]'::jsonb,
    'import',
    'atomic import price baseline test'
  ) r;
  IF _applied <> 1 OR _replayed IS NOT TRUE THEN
    RAISE EXCEPTION 'pricing_import_retry_not_idempotent: %, %', _applied, _replayed;
  END IF;
  IF (
    SELECT count(*) FROM public.price_change_log
    WHERE batch_id = '99999999-0000-4000-8000-000000000010'
  ) <> 1 THEN
    RAISE EXCEPTION 'pricing_import_retry_duplicated_history';
  END IF;

  RAISE NOTICE 'PASS: atomic price writes, import baseline reads, detailed change log, audit, outbox rollback, locked-price guard, stale-preview guard, tenant scope and idempotent replay';
END;
$pricing_atomic$;

SELECT
  'PASS: PostgreSQL 17 atomic pricing batch and verified inventory quick-edit boundary' AS verification;

-- The disposable fixture has a two-second insert-delay trigger for the
-- cancellation race test. Disable it for deterministic bulk fixture loading only.
ALTER TABLE public.products DISABLE TRIGGER test_delay_product_insert;

-- One file covering more than 500 product-tier rows must remain one transaction.
INSERT INTO public.products(id, sku, name, organization_id)
SELECT gen_random_uuid(), 'BULK-PRICE-' || lpad(g::text, 4, '0'),
       'Bulk price fixture ' || g, 'default'
FROM generate_series(1, 501) AS g;

ALTER TABLE public.products ENABLE TRIGGER test_delay_product_insert;

DO $bulk_price_batch$
DECLARE
  _rows jsonb;
  _applied integer;
  _replayed boolean;
  _batch uuid := 'abababab-0000-4000-8000-000000000501';
  _during_prices integer;
  _during_logs integer;
  _during_batches integer;
BEGIN
  SELECT jsonb_agg(jsonb_build_object(
    'product_id', p.id,
    'tier', 'retail',
    'new_price', 42
  ) ORDER BY p.sku)
  INTO _rows
  FROM public.products p
  WHERE p.sku LIKE 'BULK-PRICE-%';

  IF jsonb_array_length(_rows) <> 501 THEN
    RAISE EXCEPTION 'bulk_price_fixture_row_count_invalid';
  END IF;

  BEGIN
    SELECT r.applied, r.replayed INTO _applied, _replayed
    FROM public.apply_pricing_batch(
      _batch,
      _rows,
      'postgres_fixture',
      'one file atomic batch over 500 rows'
    ) r;

    IF _applied <> 501 OR _replayed IS TRUE THEN
      RAISE EXCEPTION 'bulk_price_batch_apply_invalid: %, %', _applied, _replayed;
    END IF;

    SELECT count(*) INTO _during_prices
    FROM public.product_prices pp
    JOIN public.products p ON p.id=pp.product_id
    WHERE p.sku LIKE 'BULK-PRICE-%' AND pp.tier='retail';
    SELECT count(*) INTO _during_logs
    FROM public.price_change_log WHERE batch_id=_batch;
    SELECT count(*) INTO _during_batches
    FROM public.pricing_apply_batches WHERE batch_id=_batch;

    IF _during_prices <> 501 OR _during_logs <> 501 OR _during_batches <> 1 THEN
      RAISE EXCEPTION 'bulk_price_batch_side_effect_counts_invalid: %, %, %',
        _during_prices, _during_logs, _during_batches;
    END IF;

    RAISE EXCEPTION USING ERRCODE='PZ501', MESSAGE='ROLLBACK_BULK_PRICE_BATCH_TEST';
  EXCEPTION WHEN SQLSTATE 'PZ501' THEN
    NULL;
  END;

  IF EXISTS (
    SELECT 1 FROM public.product_prices pp
    JOIN public.products p ON p.id=pp.product_id
    WHERE p.sku LIKE 'BULK-PRICE-%'
  ) THEN
    RAISE EXCEPTION 'bulk_price_test_rollback_left_prices';
  END IF;
  IF EXISTS (SELECT 1 FROM public.price_change_log WHERE batch_id=_batch) THEN
    RAISE EXCEPTION 'bulk_price_test_rollback_left_change_log';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pricing_apply_batches WHERE batch_id=_batch) THEN
    RAISE EXCEPTION 'bulk_price_test_rollback_left_batch';
  END IF;
END;
$bulk_price_batch$;

-- Final-SHA verification rerun marker: no SQL behavior changed.
-- 2026-12-31 checkpoint: price-import RPC signature, missing-tier baseline,
-- audited history, deterministic retry/version identity are covered by PG17.
