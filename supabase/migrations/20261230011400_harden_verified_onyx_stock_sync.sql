BEGIN;

-- Do not turn a missing warehouse quantity into a confirmed zero balance.
CREATE OR REPLACE VIEW public.ai_stock_latest_by_sku
WITH (security_invoker = true) AS
WITH latest AS (
  SELECT DISTINCT ON (s.sku, s.warehouse)
    s.sku,
    s.warehouse,
    s.quantity,
    s.created_at
  FROM public.ai_stock_snapshot s
  WHERE s.organization_id = public.current_org_id()
  ORDER BY s.sku, s.warehouse, s.created_at DESC
)
SELECT
  sku,
  CASE
    WHEN bool_or(quantity IS NULL) THEN NULL::numeric
    ELSE sum(quantity)
  END AS total_qty,
  max(created_at) AS last_snapshot
FROM latest
GROUP BY sku;

CREATE OR REPLACE FUNCTION public.preview_ai_stock_sync()
RETURNS TABLE(
  ai_skus integer,
  matched integer,
  will_update integer,
  unchanged integer,
  unmatched integer,
  ambiguous integer,
  sample_unmatched jsonb,
  sample_ambiguous jsonb,
  sample_changes jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text := public.current_org_id();
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF _org IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH latest AS (
    SELECT DISTINCT ON (s.sku, s.warehouse)
      s.sku, s.warehouse, s.quantity, s.created_at
    FROM public.ai_stock_snapshot s
    WHERE s.organization_id = _org
    ORDER BY s.sku, s.warehouse, s.created_at DESC
  ),
  src AS (
    SELECT
      sku,
      sum(quantity) AS total_qty,
      count(*) FILTER (WHERE quantity IS NULL)::integer AS missing_quantity_rows
    FROM latest
    GROUP BY sku
  ),
  candidates AS (
    SELECT
      s.sku AS ai_sku,
      s.total_qty,
      s.missing_quantity_rows,
      p.id AS product_id,
      p.sku AS p_sku,
      p.name AS p_name,
      p.stock AS p_stock,
      p.stock_known
    FROM src s
    LEFT JOIN public.products p
      ON p.organization_id = _org
     AND p.deleted_at IS NULL
     AND (
       (p.sku IS NOT NULL AND p.sku = s.sku)
       OR (p.barcode IS NOT NULL AND p.barcode = s.sku)
     )
  ),
  counts AS (
    SELECT ai_sku, count(product_id)::integer AS match_count
    FROM candidates
    GROUP BY ai_sku
  ),
  joined AS (
    SELECT c.*, cn.match_count
    FROM candidates c
    JOIN counts cn ON cn.ai_sku = c.ai_sku
  ),
  sku_summary AS (
    SELECT DISTINCT ON (ai_sku)
      ai_sku, total_qty, missing_quantity_rows, match_count
    FROM joined
    ORDER BY ai_sku
  ),
  valid_matches AS (
    SELECT *
    FROM joined
    WHERE product_id IS NOT NULL
      AND match_count = 1
      AND missing_quantity_rows = 0
  )
  SELECT
    (SELECT count(*)::integer FROM src),
    (SELECT count(*)::integer FROM valid_matches),
    (
      SELECT count(*)::integer
      FROM valid_matches
      WHERE floor(total_qty)::integer IS DISTINCT FROM coalesce(p_stock, 0)
         OR stock_known IS DISTINCT FROM true
    ),
    (
      SELECT count(*)::integer
      FROM valid_matches
      WHERE floor(total_qty)::integer = coalesce(p_stock, 0)
        AND stock_known IS TRUE
    ),
    (
      SELECT count(*)::integer
      FROM sku_summary
      WHERE match_count = 0 OR missing_quantity_rows > 0
    ),
    (
      SELECT count(*)::integer
      FROM sku_summary
      WHERE match_count > 1
    ),
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'sku', ai_sku,
            'qty', CASE WHEN missing_quantity_rows = 0 THEN floor(total_qty)::integer ELSE NULL END,
            'reason', CASE
              WHEN missing_quantity_rows > 0 THEN 'quantity_missing'
              ELSE 'product_not_found'
            END
          )
        )
        FROM (SELECT * FROM sku_summary WHERE match_count = 0 OR missing_quantity_rows > 0 LIMIT 100) u
      ),
      '[]'::jsonb
    ),
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object('sku', ai_sku, 'qty', floor(total_qty)::integer, 'products', match_count)
        )
        FROM (SELECT * FROM sku_summary WHERE match_count > 1 AND missing_quantity_rows = 0 LIMIT 100) a
      ),
      '[]'::jsonb
    ),
    coalesce(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'sku', p_sku,
            'name', p_name,
            'old', p_stock,
            'new', floor(total_qty)::integer,
            'stock_known', stock_known
          )
        )
        FROM (
          SELECT *
          FROM valid_matches
          WHERE floor(total_qty)::integer IS DISTINCT FROM coalesce(p_stock, 0)
             OR stock_known IS DISTINCT FROM true
          LIMIT 100
        ) c
      ),
      '[]'::jsonb
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.apply_ai_stock_sync()
RETURNS TABLE(
  snapshot_id uuid,
  updated integer,
  unchanged integer,
  unmatched integer,
  ambiguous integer,
  matched integer,
  changes jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text := public.current_org_id();
  _snap_id uuid;
  _changes jsonb;
  _updated integer := 0;
  _matched integer := 0;
  _unchanged integer := 0;
  _unmatched integer := 0;
  _ambiguous integer := 0;
  _incomplete integer := 0;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF _org IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned' USING ERRCODE = '42501';
  END IF;

  WITH latest AS (
    SELECT DISTINCT ON (s.sku, s.warehouse)
      s.sku, s.warehouse, s.quantity, s.created_at
    FROM public.ai_stock_snapshot s
    WHERE s.organization_id = _org
    ORDER BY s.sku, s.warehouse, s.created_at DESC
  ),
  src AS (
    SELECT
      sku,
      sum(quantity) AS total_qty,
      count(*) FILTER (WHERE quantity IS NULL)::integer AS missing_quantity_rows
    FROM latest
    GROUP BY sku
  ),
  candidates AS (
    SELECT
      s.sku AS ai_sku,
      s.total_qty,
      s.missing_quantity_rows,
      p.id AS product_id,
      p.sku AS p_sku,
      p.name AS p_name,
      p.stock AS p_stock,
      p.stock_known
    FROM src s
    LEFT JOIN public.products p
      ON p.organization_id = _org
     AND p.deleted_at IS NULL
     AND (
       (p.sku IS NOT NULL AND p.sku = s.sku)
       OR (p.barcode IS NOT NULL AND p.barcode = s.sku)
     )
  ),
  counts AS (
    SELECT ai_sku, count(product_id)::integer AS match_count
    FROM candidates
    GROUP BY ai_sku
  ),
  joined AS (
    SELECT c.*, cn.match_count
    FROM candidates c
    JOIN counts cn ON cn.ai_sku = c.ai_sku
  ),
  to_update AS (
    SELECT
      product_id,
      p_sku,
      p_name,
      p_stock AS old_stock,
      stock_known AS old_stock_known,
      floor(total_qty)::integer AS new_stock
    FROM joined
    WHERE product_id IS NOT NULL
      AND match_count = 1
      AND missing_quantity_rows = 0
      AND (
        floor(total_qty)::integer IS DISTINCT FROM coalesce(p_stock, 0)
        OR stock_known IS DISTINCT FROM true
      )
  )
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'product_id', product_id,
        'sku', p_sku,
        'name', p_name,
        'old', old_stock,
        'old_stock_known', old_stock_known,
        'new', new_stock,
        'stock_known', true
      )
    ),
    '[]'::jsonb
  )
  INTO _changes
  FROM to_update;

  WITH latest AS (
    SELECT DISTINCT ON (s.sku, s.warehouse)
      s.sku, s.warehouse, s.quantity, s.created_at
    FROM public.ai_stock_snapshot s
    WHERE s.organization_id = _org
    ORDER BY s.sku, s.warehouse, s.created_at DESC
  ),
  src AS (
    SELECT
      sku,
      sum(quantity) AS total_qty,
      count(*) FILTER (WHERE quantity IS NULL)::integer AS missing_quantity_rows
    FROM latest
    GROUP BY sku
  ),
  candidates AS (
    SELECT
      s.sku AS ai_sku,
      s.total_qty,
      s.missing_quantity_rows,
      p.id AS product_id,
      p.stock AS p_stock,
      p.stock_known
    FROM src s
    LEFT JOIN public.products p
      ON p.organization_id = _org
     AND p.deleted_at IS NULL
     AND (
       (p.sku IS NOT NULL AND p.sku = s.sku)
       OR (p.barcode IS NOT NULL AND p.barcode = s.sku)
     )
  ),
  counts AS (
    SELECT ai_sku, count(product_id)::integer AS match_count
    FROM candidates
    GROUP BY ai_sku
  ),
  joined AS (
    SELECT c.*, cn.match_count
    FROM candidates c
    JOIN counts cn ON cn.ai_sku = c.ai_sku
  ),
  sku_summary AS (
    SELECT DISTINCT ON (ai_sku)
      ai_sku, total_qty, missing_quantity_rows, match_count
    FROM joined
    ORDER BY ai_sku
  ),
  valid_matches AS (
    SELECT *
    FROM joined
    WHERE product_id IS NOT NULL
      AND match_count = 1
      AND missing_quantity_rows = 0
  )
  SELECT
    (SELECT count(*)::integer
     FROM valid_matches
     WHERE floor(total_qty)::integer IS DISTINCT FROM coalesce(p_stock, 0)
        OR stock_known IS DISTINCT FROM true),
    (SELECT count(*)::integer
     FROM valid_matches
     WHERE floor(total_qty)::integer = coalesce(p_stock, 0)
       AND stock_known IS TRUE),
    (SELECT count(*)::integer FROM sku_summary WHERE match_count = 0 OR missing_quantity_rows > 0),
    (SELECT count(*)::integer FROM sku_summary WHERE match_count > 1),
    (SELECT count(*)::integer FROM valid_matches)
  INTO _updated, _unchanged, _unmatched, _ambiguous, _matched;

  WITH latest AS (
    SELECT DISTINCT ON (s.sku, s.warehouse)
      s.sku, s.warehouse, s.quantity, s.created_at
    FROM public.ai_stock_snapshot s
    WHERE s.organization_id = _org
    ORDER BY s.sku, s.warehouse, s.created_at DESC
  )
  SELECT count(DISTINCT sku)::integer
  INTO _incomplete
  FROM latest
  WHERE quantity IS NULL;

  INSERT INTO public.stock_sync_snapshots(created_by, summary, changes, organization_id)
  VALUES(
    _uid,
    jsonb_build_object(
      'updated', _updated,
      'matched', _matched,
      'unchanged', _unchanged,
      'unmatched', _unmatched,
      'ambiguous', _ambiguous,
      'incomplete_quantity_skus', _incomplete
    ),
    _changes,
    _org
  )
  RETURNING id INTO _snap_id;

  UPDATE public.products p
  SET
    stock = (c->>'new')::integer,
    stock_known = true,
    updated_at = now()
  FROM jsonb_array_elements(_changes) c
  WHERE p.id = (c->>'product_id')::uuid
    AND p.organization_id = _org;

  INSERT INTO public.audit_logs(actor_id, action, entity, entity_id, meta, organization_id)
  VALUES(
    _uid,
    'ai_stock_sync_apply',
    'stock_sync_snapshot',
    _snap_id::text,
    jsonb_build_object(
      'updated', _updated,
      'matched', _matched,
      'unchanged', _unchanged,
      'unmatched', _unmatched,
      'ambiguous', _ambiguous,
      'incomplete_quantity_skus', _incomplete
    ),
    _org
  );

  snapshot_id := _snap_id;
  updated := _updated;
  unchanged := _unchanged;
  unmatched := _unmatched;
  ambiguous := _ambiguous;
  matched := _matched;
  changes := _changes;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.rollback_ai_stock_sync(_snapshot_id uuid)
RETURNS TABLE(restored integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text := public.current_org_id();
  _changes jsonb;
  _already timestamptz;
  _restored integer := 0;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF _org IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned' USING ERRCODE = '42501';
  END IF;

  SELECT changes, rolled_back_at
    INTO _changes, _already
  FROM public.stock_sync_snapshots
  WHERE id = _snapshot_id
    AND organization_id = _org
  FOR UPDATE;

  IF NOT FOUND OR _changes IS NULL THEN
    RAISE EXCEPTION 'snapshot_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF _already IS NOT NULL THEN
    RAISE EXCEPTION 'snapshot_already_rolled_back' USING ERRCODE = '23514';
  END IF;

  UPDATE public.products p
  SET
    stock = (c->>'old')::integer,
    -- Older snapshots predate stock_known. Restore them conservatively as unknown.
    stock_known = coalesce((c->>'old_stock_known')::boolean, false),
    updated_at = now()
  FROM jsonb_array_elements(_changes) c
  WHERE p.id = (c->>'product_id')::uuid
    AND p.organization_id = _org;

  GET DIAGNOSTICS _restored = ROW_COUNT;

  UPDATE public.stock_sync_snapshots
  SET rolled_back_at = now(), rolled_back_by = _uid
  WHERE id = _snapshot_id
    AND organization_id = _org;

  INSERT INTO public.audit_logs(actor_id, action, entity, entity_id, meta, organization_id)
  VALUES(
    _uid,
    'ai_stock_sync_rollback',
    'stock_sync_snapshot',
    _snapshot_id::text,
    jsonb_build_object('restored', _restored),
    _org
  );

  restored := _restored;
  RETURN NEXT;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.rollback_ai_stock_sync(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollback_ai_stock_sync(uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.preview_ai_stock_sync() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_ai_stock_sync() TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.apply_ai_stock_sync() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_ai_stock_sync() TO authenticated, service_role;

DO $assert$
DECLARE
  _view_definition text;
  _apply_definition text;
BEGIN
  SELECT pg_get_viewdef('public.ai_stock_latest_by_sku'::regclass, true)
  INTO _view_definition;

  IF position('quantity IS NULL' IN _view_definition) = 0 THEN
    RAISE EXCEPTION 'stock_latest_view_must_preserve_unknown_quantity';
  END IF;

  SELECT pg_get_functiondef('public.apply_ai_stock_sync()'::regprocedure)
  INTO _apply_definition;

  IF position('stock_known = true' IN _apply_definition) = 0 THEN
    RAISE EXCEPTION 'stock_sync_apply_must_mark_verified_stock_known';
  END IF;
  IF position('missing_quantity_rows = 0' IN _apply_definition) = 0 THEN
    RAISE EXCEPTION 'stock_sync_apply_must_skip_incomplete_quantities';
  END IF;
  IF has_function_privilege('anon', 'public.apply_ai_stock_sync()', 'EXECUTE') THEN
    RAISE EXCEPTION 'anon_must_not_execute_stock_sync';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.apply_ai_stock_sync()', 'EXECUTE') THEN
    RAISE EXCEPTION 'stock_sync_authenticated_admin_rpc_missing';
  END IF;
END;
$assert$;

COMMIT;
