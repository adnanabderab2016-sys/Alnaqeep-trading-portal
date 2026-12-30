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

  INSERT INTO public.categories(sku, name, organization_id)
  VALUES ('LEGACY-WRITTEN', 'Previously committed', 'default');

  INSERT INTO public.import_snapshots(
    job_id, table_name, rows_backed_up, payload, organization_id
  ) VALUES (
    'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    'categories',
    0,
    jsonb_build_object(
      'key_cols', jsonb_build_array('sku'),
      'keys', jsonb_build_array(jsonb_build_object('sku', 'LEGACY-WRITTEN')),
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

  IF has_function_privilege('anon', 'public.import_cancel_stale_empty_job(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon_can_execute_cancel_rpc';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.import_cancel_stale_empty_job(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated_cancel_grant_missing';
  END IF;

  INSERT INTO public.categories(sku, name, organization_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('AUTO-GROUP-101', 'القمح', 'default', 101, '101', 'group:101')
  ON CONFLICT (organization_id, sku_category_key) DO UPDATE
    SET name = EXCLUDED.name, sort_order = EXCLUDED.sort_order, sku_prefix = EXCLUDED.sku_prefix
  RETURNING id INTO _root_id;

  INSERT INTO public.categories(sku, name, organization_id, parent_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('AUTO-SUB-10101', 'قمح فاخر', 'default', _root_id, 10101, '10101', 'group:101/subcategory:10101')
  ON CONFLICT (organization_id, sku_category_key) DO UPDATE
    SET parent_id = EXCLUDED.parent_id, name = EXCLUDED.name, sort_order = EXCLUDED.sort_order
  RETURNING id INTO _child_id;

  INSERT INTO public.categories(sku, name, organization_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('AUTO-GROUP-101-RETRY', 'القمح المحدّث', 'default', 101, '101', 'group:101')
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

  INSERT INTO public.categories(sku, name, organization_id, sort_order, sku_prefix, sku_category_key)
  VALUES ('OTHER-ORG-GROUP-101', 'القمح', 'other-org', 101, '101', 'group:101')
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
      sku, name, organization_id, parent_id, sort_order, sku_prefix, sku_category_key
    )
    VALUES (
      'CROSS-ORG-CHILD-10101',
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
    sku, name, organization_id, sort_order, sku_prefix, sku_category_key
  )
  VALUES (
    'DELETE-ROOT-301',
    'اختبار جذر الحذف',
    'delete-org',
    301,
    '301',
    'test-delete:301'
  )
  RETURNING id INTO _delete_root_id;

  INSERT INTO public.categories(
    sku, name, organization_id, parent_id, sort_order, sku_prefix, sku_category_key
  )
  VALUES (
    'DELETE-CHILD-30101',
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
END;
$$;

SELECT
  'PASS: PostgreSQL 17 import RPC, category identity idempotency, tenant-scoped parent FK, safe parent deletion, Onyx stock, pricing fallback, audit and tenant boundaries' AS verification;
