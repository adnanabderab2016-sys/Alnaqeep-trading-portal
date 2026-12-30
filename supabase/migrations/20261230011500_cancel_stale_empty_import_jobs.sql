-- Atomically cancel only stale import jobs that have not committed any rows.
BEGIN;

CREATE OR REPLACE FUNCTION public.import_cancel_stale_empty_job(_job uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text := public.current_org_id();
  _job_row public.import_jobs%ROWTYPE;
  _snapshot record;
  _snapshot_condition text;
  _snapshot_sql text;
  _snapshot_has_rows boolean;
  _locks_released integer := 0;
BEGIN
  IF _uid IS NULL OR NOT public.can_run_import(_uid) THEN
    RAISE EXCEPTION 'unauthorized_import' USING ERRCODE = '42501';
  END IF;
  IF _org IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned' USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO _job_row
  FROM public.import_jobs
  WHERE id = _job
    AND organization_id = _org
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'import_job_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF _job_row.status NOT IN ('queued', 'running') THEN
    RAISE EXCEPTION 'import_job_not_active' USING ERRCODE = '23514';
  END IF;
  IF _job_row.updated_at > clock_timestamp() - interval '15 minutes' THEN
    RAISE EXCEPTION 'import_job_not_stale' USING ERRCODE = '23514';
  END IF;
  IF COALESCE(_job_row.rows_inserted, 0) <> 0
     OR COALESCE(_job_row.rows_updated, 0) <> 0
     OR COALESCE(_job_row.resume_cursor, 0) <> 0 THEN
    RAISE EXCEPTION 'import_job_has_committed_progress' USING ERRCODE = '23514';
  END IF;

  -- Older clients updated job counters after the UPSERT in a separate request.
  -- Snapshot keys are checked against current rows so an old committed chunk
  -- cannot be cancelled just because its progress update was lost.
  FOR _snapshot IN
    SELECT table_name, payload
    FROM public.import_snapshots
    WHERE job_id = _job
      AND organization_id = _org
  LOOP
    IF _snapshot.table_name IS DISTINCT FROM _job_row.table_name
       OR _snapshot.table_name NOT IN (
         'products', 'categories', 'product_prices',
         'ai_products_snapshot', 'ai_customers_snapshot',
         'ai_stock_snapshot', 'ai_sales_snapshot', 'ai_purchases_snapshot',
         'ai_stock_movements_snapshot', 'ai_supplier_obligations_snapshot',
         'ai_customer_receivables_snapshot', 'ai_cashiers_snapshot'
       ) THEN
      RAISE EXCEPTION 'import_snapshot_table_mismatch' USING ERRCODE = '22023';
    END IF;

    IF jsonb_typeof(_snapshot.payload->'keys') IS DISTINCT FROM 'array'
       OR jsonb_typeof(_snapshot.payload->'key_cols') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'import_snapshot_keys_invalid' USING ERRCODE = '22023';
    END IF;

    SELECT string_agg(
      format('t.%I::text IS NOT DISTINCT FROM (k.value->>%L)', column_name, column_name),
      ' AND '
    )
      INTO _snapshot_condition
    FROM jsonb_array_elements_text(_snapshot.payload->'key_cols') AS keys(column_name);

    IF _snapshot_condition IS NULL OR _snapshot_condition = '' THEN
      RAISE EXCEPTION 'import_snapshot_key_missing' USING ERRCODE = '22023';
    END IF;

    _snapshot_sql := format(
      'SELECT EXISTS (
         SELECT 1 FROM public.%I t
         WHERE t.organization_id = $2
           AND EXISTS (
             SELECT 1 FROM jsonb_array_elements($1) k
             WHERE %s
           )
       )',
      _snapshot.table_name,
      _snapshot_condition
    );
    EXECUTE _snapshot_sql
      INTO _snapshot_has_rows
      USING _snapshot.payload->'keys', _org;

    IF _snapshot_has_rows THEN
      RAISE EXCEPTION 'import_job_may_have_committed_rows' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  UPDATE public.import_jobs
     SET status = 'cancelled',
         cancelled_at = clock_timestamp(),
         finished_at = clock_timestamp(),
         updated_at = clock_timestamp(),
         duration_ms = COALESCE(
           duration_ms,
           CASE
             WHEN started_at IS NULL THEN NULL
             ELSE GREATEST(
               0,
               (EXTRACT(EPOCH FROM (clock_timestamp() - started_at)) * 1000)::integer
             )
           END
         ),
         error_summary = COALESCE(error_summary, 'cancelled_stale_before_first_write')
   WHERE id = _job
     AND organization_id = _org;

  DELETE FROM public.import_locks
   WHERE table_name = _job_row.table_name
     AND job_id = _job
     AND organization_id = _org;
  GET DIAGNOSTICS _locks_released = ROW_COUNT;

  INSERT INTO public.audit_logs(actor_id, action, entity, entity_id, meta, organization_id)
  VALUES (
    _uid,
    'import_cancelled_stale_empty',
    'import_job',
    _job::text,
    jsonb_build_object(
      'table', _job_row.table_name,
      'rows_read', _job_row.rows_read,
      'rows_inserted', 0,
      'rows_updated', 0,
      'resume_cursor', 0,
      'locks_released', _locks_released
    ),
    _org
  );

  RETURN jsonb_build_object(
    'job_id', _job,
    'status', 'cancelled',
    'locks_released', _locks_released
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.import_cancel_stale_empty_job(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_cancel_stale_empty_job(uuid) TO authenticated;

COMMIT;
