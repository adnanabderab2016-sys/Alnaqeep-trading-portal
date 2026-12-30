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
