-- Fix restore-point retention to avoid a missing admin_settings column and
-- isolate cleanup by organization. The previous routine queried a setting that
-- is not present in this schema and ranked restore points globally.
BEGIN;

CREATE OR REPLACE FUNCTION public.purge_restore_points()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _max_points integer := 10;
  _deleted integer := 0;
BEGIN
  WITH ranked AS (
    SELECT id,
           row_number() OVER (
             PARTITION BY organization_id
             ORDER BY created_at DESC, id DESC
           ) AS rn
    FROM public.system_restore_points
  )
  DELETE FROM public.system_restore_points p
  USING ranked r
  WHERE p.id = r.id
    AND r.rn > _max_points;

  GET DIAGNOSTICS _deleted = ROW_COUNT;
  RETURN _deleted;
END;
$function$;

COMMIT;
