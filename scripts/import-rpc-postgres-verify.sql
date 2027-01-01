SET request.jwt.claim.sub = '11111111-1111-4111-8111-111111111111';
SET request.jwt.claim.role = 'authenticated';
SET app.test_org = 'default';

DO $$
DECLARE
  _job public.import_jobs%ROWTYPE;
  _result jsonb;
  _root_id uuid;
  _root_retry_id uuid;
  _child_id uuid;
  _other_org_root_id uuid;
  _delete_root_id uuid;
  _delete_child_id uuid;
  _price_product_id uuid;
  _price_count_before integer;
BEGIN
  SELECT * INTO _job
  FROM public.import_jobs
  WHERE id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  IF _job.rows_inserted <> 1 OR _job.rows_updated <> 0 OR _job.resume_cursor = 0 THEN
    RAISE EXCEPTION 'chunk_progress_not_committed_atomically: %', row_to_json(_job);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.products
    WHERE sku = 'RACE-001' AND organization_id = 'default'
  ) THEN
    RAISE EXCEPTION 'chunk_write_missing';
  END IF;

  IF _job.status <> 'running' THEN
    RAISE EXCEPTION 'unexpected_job_status_after_race: %', _job.status;
  END IF;

  -- can_run_import alone must not let an authenticated user bypass the
  -- separate can_edit_prices permission through this SECURITY DEFINER RPC.
  SELECT id INTO _price_product_id
  FROM public.products
  WHERE sku = 'RACE-001' AND organization_id = 'default';
  SELECT count(*) INTO _price_count_before
  FROM public.product_prices
  WHERE product_id = _price_product_id;

  PERFORM set_config(
    'request.jwt.claim.sub',
    '22222222-2222-4222-8222-222222222222',
    true
  );
  BEGIN
    PERFORM public.import_upsert_chunk(
      'product_prices',
      jsonb_build_array(jsonb_build_object(
        'product_id', _price_product_id,
        'tier', 'retail',
        'price', 123
      )),
      'product_id,tier'
    );
    RAISE EXCEPTION 'import_permission_bypassed_price_permission';
  EXCEPTION
    WHEN SQLSTATE '42501' THEN
      IF SQLERRM <> 'pricing_permission_denied' THEN RAISE; END IF;
  END;
  PERFORM set_config(
    'request.jwt.claim.sub',
    '11111111-1111-4111-8111-111111111111',
    true
  );
  IF (SELECT count(*) FROM public.product_prices WHERE product_id = _price_product_id)
     <> _price_count_before THEN
    RAISE EXCEPTION 'unauthorized_price_import_left_a_row';
  END IF;

  INSERT INTO public.import_jobs(
    id, organization_id, table_name, status, mode, updated_at, started_at
  ) VALUES (
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'default', 'product_prices', 'running', 'apply',
    now() - interval '2 hours', now() - interval '2 hours'
  );

  INSERT INTO public.import_locks(organization_id, table_name, job_id, locked_by)
  VALUES (
    'default', 'product_prices',
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    '11111111-1111-4111-8111-111111111111'
  );

  INSERT INTO public.import_snapshots(
    job_id, table_name, rows_backed_up, payload, organization_id
  ) VALUES (
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    'product_prices',
    0,
    jsonb_build_object(
      'key_cols', jsonb_build_array('sku'),
      'keys', jsonb_build_array(jsonb_build_object('sku', 'SAFE-NEW')),
      'existing', '[]'::jsonb
    ),
    'default'
  );

  _result := public.import_cancel_stale_empty_job(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  );

  IF _result->>'status' <> 'cancelled' OR (_result->>'locks_released')::integer <> 1 THEN
    RAISE EXCEPTION 'safe_cancel_result_unexpected: %', _result;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.import_locks
    WHERE job_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  ) THEN
    RAISE EXCEPTION 'stale_job_lock_not_released';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.audit_logs
    WHERE entity_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      AND action = 'import_cancelled_stale_empty'
  ) THEN
    RAISE EXCEPTION 'safe_cancel_audit_missing';
  END IF;

  BEGIN
    PERFORM public.import_upsert_chunk(
      'product_prices',
      '[{"sku":"AFTER-CANCEL","name":"Must not write"}]'::jsonb,
      'sku'
    );
    RAISE EXCEPTION 'write_after_cancel_was_allowed';
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN
      IF SQLERRM <> 'import_lock_not_found' THEN RAISE; END IF;
  END;


  INSERT INTO public.import_jobs(
    id, organization_id, table_name, status, mode, updated_at, started_at
  ) VALUES (
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'default', 'categories', 'running', 'apply',
    now() - interval '2 hours', now() - interval '2 hours'
  );

  INSERT INTO public.import_locks(organization_id, table_name, job_id, locked_by)
  VALUES (
    'default', 'categories',
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    '11111111-1111-4111-8111-111111111111'
  );

  INSERT INTO public.categories(name, organization_id)
  VALUES ('Previously committed', 'default');

  INSERT INTO public.import_snapshots(
    job_id, table_name, rows_backed_up, payload, organization_id
  ) VALUES (
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'categories',
    0,
    jsonb_build_object(
      'key_cols', jsonb_build_array('name'),
      'keys', jsonb_build_array(jsonb_build_object('name', 'Previously committed')),
      'existing', '[]'::jsonb
    ),
    'default'
  );

  BEGIN
    PERFORM public.import_cancel_stale_empty_job(
      'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
    );
    RAISE EXCEPTION 'legacy_committed_chunk_was_cancelled';
  EXCEPTION
    WHEN SQLSTATE '23514' THEN
      IF SQLERRM <> 'import_job_may_have_committed_rows' THEN RAISE; END IF;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.import_jobs
    WHERE id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      AND status = 'running'
  ) THEN
    RAISE EXCEPTION 'legacy_committed_job_was_marked_cancelled';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.import_locks
    WHERE job_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
      AND table_name = 'categories'
  ) THEN
    RAISE EXCEPTION 'legacy_committed_job_lock_was_released';
  END IF;

  PERFORM set_config('app.test_org', 'other-org', true);
  BEGIN
    PERFORM public.import_cancel_stale_empty_job(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    );
    RAISE EXCEPTION 'cross_org_cancel_was_allowed';
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  PERFORM set_config('app.test_org', 'default', true);

  IF has_function_privilege('anon', 'public.import_cancel_stale_empty_job(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon_can_execute_cancel_rpc';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.import_cancel_stale_empty_job(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated_cancel_grant_missing';
  END IF;

  INSERT INTO public.categories(name, organization_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('القمح', 'default', 101, '101', 'group:101')
  ON CONFLICT (organization_id, sku_category_key) DO UPDATE
    SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order, sku_prefix = EXCLUDED.sku_prefix
  RETURNING id INTO _root_id;

  INSERT INTO public.categories(name, organization_id, parent_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('قمح فاخر', 'default', _root_id, 10101, '10101', 'group:101/subcategory:10101')
  ON CONFLICT (organization_id, sku_category_key) DO UPDATE
    SET parent_id = EXCLUDED.parent_id, name = EXCLUDED.name, sort_order = EXCLUDED.sort_order
  RETURNING id INTO _child_id;

  INSERT INTO public.categories(name, organization_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('القمح المحدّث', 'default', 101, '101', 'group:101')
  ON CONFLICT (organization_id, sku_category_key) DO UPDATE
    SET name = EXCLUDED.name
  RETURNING id INTO _root_retry_id;

  IF _root_id IS DISTINCT FROM _root_retry_id THEN
    RAISE EXCEPTION 'category_import_not_idempotent';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.categories
    WHERE id = _child_id AND parent_id = _root_id
      AND sku_category_key = 'group:101/subcategory:10101'
  ) THEN
    RAISE EXCEPTION 'category_parent_child_link_missing';
  END IF;

  INSERT INTO public.categories(name, organization_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('قمح مؤسسة أخرى', 'other-org', 101, '101', 'group:101')
  ON CONFLICT (organization_id, sku_category_key) DO UPDATE
    SET name = EXCLUDED.name
  RETURNING id INTO _other_org_root_id;

  IF _other_org_root_id IS NULL OR _other_org_root_id = _root_id THEN
    RAISE EXCEPTION 'category_identity_not_scoped_to_organization';
  END IF;

  -- Even a valid category id from another tenant must not be accepted as a
  -- parent. This is enforced by a composite (organization_id, parent_id) FK.
  BEGIN
    INSERT INTO public.categories(
      name, organization_id, parent_id, sort_order, sku_prefix, sku_category_key
    )
    VALUES (
      'تصنيف ابن من مؤسسة أخرى',
      'other-org',
      _root_id,
      10101,
      '10101',
      'group:101/subcategory:10101'
    );
    RAISE EXCEPTION 'cross_org_parent_reference_was_allowed';
  EXCEPTION
    WHEN foreign_key_violation THEN NULL;
  END;

  -- Deleting a parent must unparent its children without nulling or changing
  -- the tenant key. This keeps the old SET NULL behavior safely tenant-scoped.
  INSERT INTO public.categories(
    name, organization_id, sort_order, sku_prefix, sku_category_key
  )
  VALUES (
    'اختبار جذر الحذف',
    'delete-org',
    301,
    '301',
    'test-delete:301'
  )
  RETURNING id INTO _delete_root_id;

  INSERT INTO public.categories(
    name, organization_id, parent_id, sort_order, sku_prefix, sku_category_key
  )
  VALUES (
    'اختبار ابن بعد حذف الأب',
    'delete-org',
    _delete_root_id,
    30101,
    '30101',
    'test-delete:301/subcategory:30101'
  )
  RETURNING id INTO _delete_child_id;

  DELETE FROM public.categories WHERE id = _delete_root_id;

  IF NOT EXISTS (
    SELECT 1 FROM public.categories
    WHERE id = _delete_child_id
      AND organization_id = 'delete-org'
      AND parent_id IS NULL
  ) THEN
    RAISE EXCEPTION 'category_parent_delete_did_not_preserve_child_tenant';
  END IF;

  -- Global name uniqueness must be replaced by organization + name.
  IF EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'categories'
      AND indexname = 'categories_name_key'
  ) THEN
    RAISE EXCEPTION 'global_category_name_index_still_exists';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public'
      AND tablename = 'categories'
      AND indexname = 'categories_organization_name_uidx'
  ) THEN
    RAISE EXCEPTION 'organization_category_name_index_missing';
  END IF;

  -- The previous legacy-cancellation assertion intentionally leaves its
  -- category lock in place; remove that verified fixture lock before creating
  -- a fresh running category-import job for the name-scope assertions.
  DELETE FROM public.import_locks
  WHERE job_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  INSERT INTO public.import_jobs(
    id, organization_id, table_name, status, mode, user_id
  ) VALUES (
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    'default',
    'categories',
    'running',
    'apply',
    '11111111-1111-4111-8111-111111111111'
  );
  INSERT INTO public.import_locks(organization_id, table_name, job_id, locked_by)
  VALUES (
    'default',
    'categories',
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    '11111111-1111-4111-8111-111111111111'
  );

  -- The import RPC supplies organization_id from the authenticated context.
  -- The same category name must coexist in two organizations and stay
  -- idempotent when re-imported inside either organization.
  _result := public.import_upsert_chunk(
    'categories',
    '[{"name":"اسم واحد في أكثر من مؤسسة"}]'::jsonb,
    'organization_id,name'
  );
  IF (_result->>'inserted')::integer <> 1 OR (_result->>'updated')::integer <> 0 THEN
    RAISE EXCEPTION 'tenant_category_name_first_insert_failed: %', _result;
  END IF;

  _result := public.import_upsert_chunk(
    'categories',
    '[{"name":"اسم واحد في أكثر من مؤسسة"}]'::jsonb,
    'organization_id,name'
  );
  IF (_result->>'inserted')::integer <> 0 OR (_result->>'updated')::integer <> 1 THEN
    RAISE EXCEPTION 'tenant_category_name_retry_not_idempotent: %', _result;
  END IF;

  INSERT INTO public.import_jobs(
    id, organization_id, table_name, status, mode, user_id
  ) VALUES (
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    'other-org',
    'categories',
    'running',
    'apply',
    '11111111-1111-4111-8111-111111111111'
  );
  INSERT INTO public.import_locks(organization_id, table_name, job_id, locked_by)
  VALUES (
    'other-org',
    'categories',
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    '11111111-1111-4111-8111-111111111111'
  );

  PERFORM set_config('app.test_org', 'other-org', true);
  _result := public.import_upsert_chunk(
    'categories',
    '[{"name":"اسم واحد في أكثر من مؤسسة"}]'::jsonb,
    'organization_id,name'
  );
  IF (_result->>'inserted')::integer <> 1 OR (_result->>'updated')::integer <> 0 THEN
    RAISE EXCEPTION 'same_category_name_cross_tenant_insert_failed: %', _result;
  END IF;

  IF (
    SELECT count(*) FROM public.categories
    WHERE name = 'اسم واحد في أكثر من مؤسسة'
      AND organization_id IN ('default', 'other-org')
  ) <> 2 THEN
    RAISE EXCEPTION 'same_name_not_persisted_once_per_organization';
  END IF;
  PERFORM set_config('app.test_org', 'default', true);
  DELETE FROM public.import_locks
  WHERE job_id IN (
    'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  );
END;
$$;


DO $stock_known_import$
DECLARE
  _result jsonb;
BEGIN
  -- The earlier race test asserted this lock and its committed counters.
  -- Release it now so this second products import gets an independent lock.
  DELETE FROM public.import_locks
  WHERE job_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  -- Pre-existing legacy products have numeric balances but no verified marker.
  INSERT INTO public.products(sku, name, organization_id, stock, stock_known)
  VALUES
    ('LEGACY-EXPLICIT', 'Legacy item', 'default', 0, false),
    ('LEGACY-KEEP', 'Verified item', 'default', 86, true);

  INSERT INTO public.import_jobs(
    id, organization_id, table_name, status, mode, user_id
  ) VALUES (
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    'default',
    'products',
    'running',
    'apply',
    '11111111-1111-4111-8111-111111111111'
  );
  INSERT INTO public.import_locks(organization_id, table_name, job_id, locked_by)
  VALUES (
    'default',
    'products',
    'ffffffff-ffff-4fff-8fff-ffffffffffff',
    '11111111-1111-4111-8111-111111111111'
  );

  -- Compatibility with old clients: explicit stock is trusted server-side,
  -- even when the caller does not send stock_known.
  _result := public.import_upsert_chunk(
    'products',
    '[{"sku":"LEGACY-EXPLICIT","name":"Legacy item","stock":86}]'::jsonb,
    'sku'
  );
  IF (_result->>'updated')::integer <> 1 OR NOT EXISTS (
    SELECT 1 FROM public.products
    WHERE sku='LEGACY-EXPLICIT' AND stock=86 AND stock_known IS TRUE
  ) THEN
    RAISE EXCEPTION 'explicit_legacy_stock_not_marked_known: %', _result;
  END IF;

  -- A catalog-only update must not erase a previously verified balance.
  _result := public.import_upsert_chunk(
    'products',
    '[{"sku":"LEGACY-EXPLICIT","name":"Catalog-only rename"}]'::jsonb,
    'sku'
  );
  IF NOT EXISTS (
    SELECT 1 FROM public.products
    WHERE sku='LEGACY-EXPLICIT'
      AND name='Catalog-only rename'
      AND stock=86
      AND stock_known IS TRUE
  ) THEN
    RAISE EXCEPTION 'catalog_only_import_changed_known_stock';
  END IF;

  -- New products without an explicit balance remain unknown, regardless of
  -- any client-supplied stock_known flag.
  _result := public.import_upsert_chunk(
    'products',
    '[{"sku":"NEW-UNKNOWN","name":"Unknown balance","stock_known":true}]'::jsonb,
    'sku'
  );
  IF NOT EXISTS (
    SELECT 1 FROM public.products
    WHERE sku='NEW-UNKNOWN' AND stock_known IS FALSE
  ) THEN
    RAISE EXCEPTION 'client_stock_known_flag_was_trusted';
  END IF;

  -- Explicit zero is a known zero, not missing stock.
  _result := public.import_upsert_chunk(
    'products',
    '[{"sku":"KNOWN-ZERO","name":"Zero balance","stock":0}]'::jsonb,
    'sku'
  );
  IF NOT EXISTS (
    SELECT 1 FROM public.products
    WHERE sku='KNOWN-ZERO' AND stock=0 AND stock_known IS TRUE
  ) THEN
    RAISE EXCEPTION 'explicit_zero_not_marked_known';
  END IF;

  BEGIN
    PERFORM public.import_upsert_chunk(
      'products',
      '[{"sku":"NEGATIVE-STOCK","name":"Invalid","stock":-1}]'::jsonb,
      'sku'
    );
    RAISE EXCEPTION 'negative_product_stock_was_allowed';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN
      IF SQLERRM <> 'product_stock_quantity_invalid' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.import_upsert_chunk(
      'products',
      '[{"sku":"INVALID-STOCK","name":"Invalid","stock":"not-a-number"}]'::jsonb,
      'sku'
    );
    RAISE EXCEPTION 'non_numeric_product_stock_was_allowed';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN
      IF SQLERRM <> 'product_stock_quantity_invalid' THEN RAISE; END IF;
  END;

  IF EXISTS (
    SELECT 1 FROM public.products
    WHERE sku IN ('NEGATIVE-STOCK','INVALID-STOCK')
  ) THEN
    RAISE EXCEPTION 'invalid_stock_product_was_persisted';
  END IF;

  DELETE FROM public.import_locks
  WHERE job_id='ffffffff-ffff-4fff-8fff-ffffffffffff';
END;
$stock_known_import$;


SELECT
  'PASS: PostgreSQL 17 import RPC, tenant-scoped category identity and names, parent FK, safe parent deletion, Onyx stock, pricing fallback, audit and tenant boundaries' AS verification;
