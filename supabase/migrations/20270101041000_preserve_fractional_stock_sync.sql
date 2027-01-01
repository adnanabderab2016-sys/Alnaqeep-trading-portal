-- Preserve fractional stock across Onyx and AI stock-sync preview/apply/rollback.
-- products.stock and products.stock_baseline are NUMERIC(14,3) after the prior migration.
-- Keep authorization, SECURITY DEFINER and search_path contracts unchanged.

BEGIN;

CREATE OR REPLACE FUNCTION public.apply_ai_stock_sync()
 RETURNS TABLE(snapshot_id uuid, updated integer, unchanged integer, unmatched integer, ambiguous integer, matched integer, changes jsonb)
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

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT sku, sum(quantity) AS total_qty
      FROM (
        SELECT DISTINCT ON (s.sku, s.warehouse) s.sku, s.warehouse, s.quantity
        FROM public.ai_stock_snapshot s
        WHERE s.organization_id = _org
        ORDER BY s.sku, s.warehouse, s.created_at DESC
      ) latest
      GROUP BY sku
    ) quantities
    WHERE total_qty IS NOT NULL AND total_qty <> round(total_qty, 3)
  ) THEN
    RAISE EXCEPTION 'stock_quantity_precision_exceeds_3_decimals' USING ERRCODE = '22023';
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
      total_qty::numeric(14,3) AS new_stock
    FROM joined
    WHERE product_id IS NOT NULL
      AND match_count = 1
      AND missing_quantity_rows = 0
      AND (
        total_qty::numeric(14,3) IS DISTINCT FROM coalesce(p_stock, 0)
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
     WHERE total_qty::numeric(14,3) IS DISTINCT FROM coalesce(p_stock, 0)
        OR stock_known IS DISTINCT FROM true),
    (SELECT count(*)::integer
     FROM valid_matches
     WHERE total_qty::numeric(14,3) = coalesce(p_stock, 0)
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
    stock = (c->>'new')::numeric(14,3),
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


CREATE OR REPLACE FUNCTION public.preview_ai_stock_sync()
 RETURNS TABLE(ai_skus integer, matched integer, will_update integer, unchanged integer, unmatched integer, ambiguous integer, sample_unmatched jsonb, sample_ambiguous jsonb, sample_changes jsonb)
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

  IF EXISTS (
    SELECT 1
    FROM (
      SELECT sku, sum(quantity) AS total_qty
      FROM (
        SELECT DISTINCT ON (s.sku, s.warehouse) s.sku, s.warehouse, s.quantity
        FROM public.ai_stock_snapshot s
        WHERE s.organization_id = _org
        ORDER BY s.sku, s.warehouse, s.created_at DESC
      ) latest
      GROUP BY sku
    ) quantities
    WHERE total_qty IS NOT NULL AND total_qty <> round(total_qty, 3)
  ) THEN
    RAISE EXCEPTION 'stock_quantity_precision_exceeds_3_decimals' USING ERRCODE = '22023';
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
      WHERE total_qty::numeric(14,3) IS DISTINCT FROM coalesce(p_stock, 0)
         OR stock_known IS DISTINCT FROM true
    ),
    (
      SELECT count(*)::integer
      FROM valid_matches
      WHERE total_qty::numeric(14,3) = coalesce(p_stock, 0)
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
            'qty', CASE WHEN missing_quantity_rows = 0 THEN total_qty::numeric(14,3) ELSE NULL END,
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
          jsonb_build_object('sku', ai_sku, 'qty', total_qty::numeric(14,3), 'products', match_count)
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
            'new', total_qty::numeric(14,3),
            'stock_known', stock_known
          )
        )
        FROM (
          SELECT *
          FROM valid_matches
          WHERE total_qty::numeric(14,3) IS DISTINCT FROM coalesce(p_stock, 0)
             OR stock_known IS DISTINCT FROM true
          LIMIT 100
        ) c
      ),
      '[]'::jsonb
    );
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
    stock = (c->>'old')::numeric(14,3),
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


CREATE OR REPLACE FUNCTION public.onyx_reconcile_preview(_dataset_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _res jsonb;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.onyx_datasets d WHERE d.id=_dataset_id AND d.organization_id=_org)
  THEN RAISE EXCEPTION 'dataset_not_found' USING ERRCODE='P0002'; END IF;
  -- A single missing quantity invalidates this stock reconciliation. Never sum
  -- only the known warehouse rows or convert NULL into an apparent zero balance.
  IF EXISTS (
    SELECT 1
    FROM public.onyx_dataset_rows r
    WHERE r.dataset_id = _dataset_id
      AND r.organization_id = _org
      AND r.kind IN ('stock', 'products')
      AND r.quantity IS NULL
  ) THEN
    RAISE EXCEPTION 'onyx_stock_quantity_missing' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT NULLIF(TRIM(r.sku), '') AS sku, SUM(r.quantity) AS qty
      FROM public.onyx_dataset_rows r
      WHERE r.dataset_id = _dataset_id
        AND r.organization_id = _org
        AND r.kind IN ('stock', 'products')
      GROUP BY 1
    ) quantities
    WHERE qty <> round(qty, 3)
  ) THEN
    RAISE EXCEPTION 'stock_quantity_precision_exceeds_3_decimals' USING ERRCODE = '22023';
  END IF;
  WITH src AS (
    SELECT NULLIF(TRIM(r.sku),'') sku,SUM(r.quantity) qty,MAX(COALESCE(r.price,r.cost,0)) unit_value
    FROM public.onyx_dataset_rows r
    WHERE r.dataset_id=_dataset_id AND r.organization_id=_org AND r.kind IN('stock','products')
    GROUP BY 1
  ),
  cand AS (
    SELECT s.sku,s.qty,s.unit_value,p.id product_id,p.name p_name,COALESCE(p.stock,0) p_stock
    FROM src s LEFT JOIN public.products p
      ON p.organization_id=_org AND p.deleted_at IS NULL
     AND ((p.sku IS NOT NULL AND TRIM(p.sku)=s.sku) OR (p.barcode IS NOT NULL AND TRIM(p.barcode)=s.sku))
    WHERE s.sku IS NOT NULL
  ),
  cnt AS(SELECT sku,count(product_id) n FROM cand GROUP BY sku),
  j AS(SELECT c.*,cnt.n FROM cand c JOIN cnt ON cnt.sku=c.sku)
  SELECT jsonb_build_object(
    'dataset_id',_dataset_id,'total_records',(SELECT count(*) FROM src),
    'matched',count(*) FILTER(WHERE product_id IS NOT NULL AND n=1),
    'unchanged',count(*) FILTER(WHERE product_id IS NOT NULL AND n=1 AND qty::numeric(14,3)=p_stock),
    'modified',count(*) FILTER(WHERE product_id IS NOT NULL AND n=1 AND qty::numeric(14,3) IS DISTINCT FROM p_stock),
    'new_records',count(*) FILTER(WHERE product_id IS NULL),
    'ambiguous',(SELECT count(DISTINCT sku) FROM j WHERE n>1),
    'missing_in_file',(SELECT count(*) FROM public.products p WHERE p.organization_id=_org AND p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM src s WHERE s.sku=TRIM(p.sku))),
    'qty_diff_total',COALESCE(sum(qty::numeric(14,3)-p_stock) FILTER(WHERE product_id IS NOT NULL AND n=1),0),
    'value_diff_total',COALESCE(sum((qty::numeric(14,3)-p_stock)*COALESCE(unit_value,0)) FILTER(WHERE product_id IS NOT NULL AND n=1),0),
    'diff_items',COALESCE((SELECT jsonb_agg(x) FROM(
      SELECT sku,p_name name,p_stock live_qty,qty::numeric(14,3) file_qty,qty::numeric(14,3)-p_stock diff,
        round((qty::numeric(14,3)-p_stock)*COALESCE(unit_value,0),2) value_diff
      FROM j WHERE product_id IS NOT NULL AND n=1 AND qty::numeric(14,3) IS DISTINCT FROM p_stock
      ORDER BY abs(qty::numeric(14,3)-p_stock) DESC LIMIT 500)x),'[]'::jsonb),
    'errors',COALESCE((SELECT jsonb_agg(y) FROM(
      SELECT DISTINCT sku,n matches,'sku_ambiguous' error FROM j WHERE n>1 LIMIT 200)y),'[]'::jsonb)
  ) INTO _res FROM j;
  RETURN COALESCE(_res,'{}'::jsonb);
END;
$function$;


CREATE OR REPLACE FUNCTION public.onyx_reconcile_apply(_dataset_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _summary jsonb; _changes jsonb; _snap uuid; _updated int:=0; _run uuid;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.onyx_datasets d WHERE d.id=_dataset_id AND d.organization_id=_org)
  THEN RAISE EXCEPTION 'dataset_not_found' USING ERRCODE='P0002'; END IF;
  -- A single missing quantity invalidates this stock reconciliation. Never sum
  -- only the known warehouse rows or convert NULL into an apparent zero balance.
  IF EXISTS (
    SELECT 1
    FROM public.onyx_dataset_rows r
    WHERE r.dataset_id = _dataset_id
      AND r.organization_id = _org
      AND r.kind IN ('stock', 'products')
      AND r.quantity IS NULL
  ) THEN
    RAISE EXCEPTION 'onyx_stock_quantity_missing' USING ERRCODE = '22023';
  END IF;
  _summary:=public.onyx_reconcile_preview(_dataset_id);

  WITH src AS (
    SELECT NULLIF(TRIM(r.sku),'') sku,SUM(r.quantity) qty
    FROM public.onyx_dataset_rows r
    WHERE r.dataset_id=_dataset_id AND r.organization_id=_org AND r.kind IN('stock','products')
    GROUP BY 1
  ),
  cand AS (
    SELECT s.sku,s.qty,p.id product_id,p.name p_name,COALESCE(p.stock,0) p_stock,p.stock_known p_stock_known
    FROM src s JOIN public.products p
      ON p.organization_id=_org AND p.deleted_at IS NULL
     AND ((p.sku IS NOT NULL AND TRIM(p.sku)=s.sku) OR (p.barcode IS NOT NULL AND TRIM(p.barcode)=s.sku))
    WHERE s.sku IS NOT NULL
  ),
  cnt AS(SELECT sku,count(*) n FROM cand GROUP BY sku)
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'product_id', c.product_id,
        'sku', c.sku,
        'name', c.p_name,
        'old', c.p_stock,
        'old_stock_known', c.p_stock_known,
        'new', c.qty::numeric(14,3)
      )
    ),
    '[]'::jsonb
  )
  INTO _changes FROM cand c JOIN cnt ON cnt.sku=c.sku WHERE cnt.n=1 AND c.qty::numeric(14,3) IS DISTINCT FROM c.p_stock;

  INSERT INTO public.stock_sync_snapshots(created_by,summary,changes,organization_id)
  VALUES(_uid,_summary,_changes,_org) RETURNING id INTO _snap;
  UPDATE public.products p SET stock=(ch->>'new')::numeric(14,3),stock_known=true,updated_at=now()
  FROM jsonb_array_elements(_changes) ch WHERE p.id=(ch->>'product_id')::uuid AND p.organization_id=_org;
  GET DIAGNOSTICS _updated=ROW_COUNT;

  INSERT INTO public.onyx_reconcile_runs(dataset_id,mode,summary,snapshot_id,created_by,organization_id)
  VALUES(_dataset_id,'apply',_summary||jsonb_build_object('applied',_updated),_snap,_uid,_org) RETURNING id INTO _run;
  RETURN _summary||jsonb_build_object('applied',_updated,'snapshot_id',_snap,'run_id',_run);
END;
$function$;


-- Order creation must reserve whole, verified stock inside the same transaction.
-- Lock products in deterministic SKU order and include outstanding pending orders so
-- concurrent customer checkouts cannot both consume the same available quantity.
CREATE OR REPLACE FUNCTION public.create_order(_items jsonb, _notes text DEFAULT NULL::text)
RETURNS TABLE(order_id uuid, order_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _tier customer_tier;
  _approved boolean;
  _total numeric(14,2) := 0;
  _new_order_id uuid;
  _new_order_code text;
  _recent_count integer;
  _item jsonb;
  _pid uuid;
  _requested_qty numeric;
  _qty integer;
  _reserved_qty bigint;
  _current_order_qty bigint;
  _price numeric(12,2);
  _prod record;
  _price_snap jsonb := '[]'::jsonb;
  _previous_internal_flag text;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT p.tier, p.is_approved
    INTO _tier, _approved
  FROM public.profiles p
  WHERE p.id = _uid;

  IF NOT COALESCE(_approved, false) THEN
    RAISE EXCEPTION 'account_not_approved' USING ERRCODE = '42501';
  END IF;

  IF public.current_org_id() IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned' USING ERRCODE = '42501';
  END IF;

  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) = 0 THEN
    RAISE EXCEPTION 'empty_order' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_items) item(value)
    WHERE NOT (item.value ? 'product_id')
       OR NOT (item.value ? 'quantity')
       OR (item.value->>'quantity') !~ '^[0-9]+
-- The stock importer calls this RPC before writing any fractional balance.
CREATE OR REPLACE FUNCTION public.assert_fractional_product_stock_schema()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _data_type text;
  _scale integer;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT data_type, numeric_scale
    INTO _data_type, _scale
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'products'
    AND column_name = 'stock';

  IF NOT FOUND OR _data_type <> 'numeric' OR COALESCE(_scale, 0) < 3 THEN
    RAISE EXCEPTION 'fractional_stock_schema_required' USING ERRCODE = '22023';
  END IF;

  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.assert_fractional_product_stock_schema() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_fractional_product_stock_schema() TO authenticated;
COMMENT ON FUNCTION public.assert_fractional_product_stock_schema()
IS 'Admin-only capability check: true only when products.stock preserves at least three decimal places.';

COMMIT;

  ) THEN
    RAISE EXCEPTION 'invalid_quantity' USING ERRCODE = '22023';
  END IF;

  SELECT COUNT(*)::integer
    INTO _recent_count
  FROM public.orders o
  WHERE o.user_id = _uid
    AND o.organization_id = public.current_org_id()
    AND o.created_at > now() - interval '2 minutes';

  IF _recent_count >= 3 THEN
    RAISE EXCEPTION 'duplicate_order_rate_limit' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.orders (user_id, tier, total, notes, status)
  VALUES (_uid, _tier, 0, _notes, 'pending')
  RETURNING public.orders.id, public.orders.order_code
    INTO _new_order_id, _new_order_code;

  -- Deterministic product order prevents deadlocks between multi-item carts.
  FOR _item IN
    SELECT item.value
    FROM jsonb_array_elements(_items) AS item(value)
    ORDER BY (item.value->>'product_id')::uuid
  LOOP
    _pid := (_item->>'product_id')::uuid;
    _requested_qty := (_item->>'quantity')::numeric;

    IF _requested_qty IS NULL
       OR _requested_qty <= 0
       OR _requested_qty <> trunc(_requested_qty)
       OR _requested_qty > 2147483647 THEN
      RAISE EXCEPTION 'invalid_quantity' USING ERRCODE = '22023';
    END IF;
    _qty := _requested_qty::integer;

    -- SECURITY DEFINER bypasses RLS: enforce tenant, publication, activation,
    -- verified stock and lock the product row before checking pending reservations.
    SELECT p.id, p.name, p.unit, p.sku, p.barcode, p.is_active,
           p.stock_known, p.stock, p.deleted_at
      INTO _prod
    FROM public.products p
    WHERE p.id = _pid
      AND p.organization_id = public.current_org_id()
      AND p.is_customer_visible IS TRUE
      AND p.is_active IS TRUE
      AND p.stock_known IS TRUE
      AND p.deleted_at IS NULL
    FOR UPDATE;

    IF _prod.id IS NULL THEN
      RAISE EXCEPTION 'product_unavailable_or_stock_unknown' USING ERRCODE = '23514';
    END IF;

    -- Pending/reviewing orders reserve stock. Confirmed orders are excluded because
    -- their stock has already been deducted by apply_order_stock().
    SELECT COALESCE(
      SUM(GREATEST(COALESCE(oi.approved_quantity, oi.quantity), 0)),
      0
    )::bigint
      INTO _reserved_qty
    FROM public.orders o
    JOIN public.order_items oi ON oi.order_id = o.id
    WHERE o.organization_id = public.current_org_id()
      AND o.id <> _new_order_id
      AND o.status::text IN ('pending', 'reviewing')
      AND COALESCE(o.stock_deducted, false) IS FALSE
      AND oi.product_id = _pid;

    -- Include a repeated product line already inserted from this same payload.
    SELECT COALESCE(SUM(oi.quantity), 0)::bigint
      INTO _current_order_qty
    FROM public.order_items oi
    WHERE oi.order_id = _new_order_id
      AND oi.product_id = _pid;

    IF floor(COALESCE(_prod.stock, 0))::bigint
       < COALESCE(_reserved_qty, 0) + COALESCE(_current_order_qty, 0) + _qty THEN
      RAISE EXCEPTION 'insufficient_product_stock' USING ERRCODE = '23514';
    END IF;

    SELECT pp.price
      INTO _price
    FROM public.product_prices pp
    WHERE pp.product_id = _pid
      AND pp.tier = _tier
      AND pp.organization_id = public.current_org_id()
    FOR SHARE;

    IF _price IS NULL OR _price <= 0 THEN
      RAISE EXCEPTION 'price_missing_or_invalid' USING ERRCODE = '23514';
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

-- Import writes must fail closed while products.stock is still an integer column.
-- The stock importer calls this RPC before writing any fractional balance.
CREATE OR REPLACE FUNCTION public.assert_fractional_product_stock_schema()
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _data_type text;
  _scale integer;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT data_type, numeric_scale
    INTO _data_type, _scale
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'products'
    AND column_name = 'stock';

  IF NOT FOUND OR _data_type <> 'numeric' OR COALESCE(_scale, 0) < 3 THEN
    RAISE EXCEPTION 'fractional_stock_schema_required' USING ERRCODE = '22023';
  END IF;

  RETURN TRUE;
END;
$function$;

REVOKE ALL ON FUNCTION public.assert_fractional_product_stock_schema() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_fractional_product_stock_schema() TO authenticated;
COMMENT ON FUNCTION public.assert_fractional_product_stock_schema()
IS 'Admin-only capability check: true only when products.stock preserves at least three decimal places.';

COMMIT;
