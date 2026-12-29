BEGIN;

CREATE OR REPLACE FUNCTION public.import_upsert_chunk(
  _table text,
  _rows jsonb,
  _on_conflict text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _cols text[];
  _key_cols text[];
  _nonkey_cols text[];
  _col text;
  _sql text;
  _insert_list text := '';
  _update_list text := '';
  _conflict_target text;
  _inserted int := 0;
  _updated int := 0;
  _allowed text[] := ARRAY[
    'ai_products_snapshot',
    'ai_customers_snapshot',
    'ai_stock_snapshot',
    'ai_sales_snapshot',
    'ai_purchases_snapshot',
    'ai_stock_movements_snapshot',
    'ai_supplier_obligations_snapshot',
    'ai_customer_receivables_snapshot',
    'ai_cashiers_snapshot',
    'products',
    'categories',
    'product_prices'
  ];
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.can_run_import(auth.uid()) THEN
    RAISE EXCEPTION 'unauthorized_import' USING ERRCODE = '42501';
  END IF;

  IF NOT (_table = ANY(_allowed)) THEN
    RAISE EXCEPTION 'import_upsert_chunk: table % not allowed', _table
      USING ERRCODE = '22023';
  END IF;

  IF _rows IS NULL OR jsonb_typeof(_rows) <> 'array' THEN
    RAISE EXCEPTION 'invalid_import_rows' USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(_rows) = 0 THEN
    RETURN jsonb_build_object('inserted', 0, 'updated', 0);
  END IF;

  IF jsonb_typeof(_rows->0) <> 'object' THEN
    RAISE EXCEPTION 'invalid_import_row' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg(keys.key ORDER BY keys.key)
    INTO _cols
  FROM jsonb_object_keys(_rows->0) AS keys(key);

  IF _cols IS NULL OR cardinality(_cols) = 0 THEN
    RETURN jsonb_build_object('inserted', 0, 'updated', 0);
  END IF;

  -- Only canonical, simple column-name lists are accepted. Expressions, SQL
  -- fragments, comments, quoting and statement separators are rejected.
  IF _on_conflict IS NULL
     OR _on_conflict !~ '^[a-z_][a-z0-9_]*(,[a-z_][a-z0-9_]*)*$' THEN
    RAISE EXCEPTION 'invalid_import_conflict_target' USING ERRCODE = '22023';
  END IF;

  _key_cols := string_to_array(_on_conflict, ',');

  IF cardinality(_key_cols) = 0 OR NOT (_key_cols <@ _cols) THEN
    RAISE EXCEPTION 'invalid_import_conflict_columns' USING ERRCODE = '22023';
  END IF;

  -- The conflict target must match a real, non-partial unique index on the
  -- allowlisted target table. This prevents callers from selecting arbitrary
  -- keys or injecting SQL into the ON CONFLICT clause.
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index i
    WHERE i.indrelid = format('public.%I', _table)::regclass
      AND i.indisunique
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
      AND i.indnkeyatts = cardinality(_key_cols)
      AND ARRAY(
        SELECT a.attname::text
        FROM unnest(i.indkey) WITH ORDINALITY AS key_col(attnum, ord)
        JOIN pg_attribute a
          ON a.attrelid = i.indrelid
         AND a.attnum = key_col.attnum
        WHERE key_col.ord <= i.indnkeyatts
        ORDER BY key_col.ord
      ) = _key_cols
  ) THEN
    RAISE EXCEPTION 'import_conflict_target_not_unique' USING ERRCODE = '22023';
  END IF;

  SELECT string_agg(format('%I', key_col.column_name), ', ' ORDER BY key_col.ordinality)
    INTO _conflict_target
  FROM unnest(_key_cols) WITH ORDINALITY AS key_col(column_name, ordinality);

  FOREACH _col IN ARRAY _cols LOOP
    _insert_list := _insert_list || format('%I,', _col);
  END LOOP;
  _insert_list := rtrim(_insert_list, ',');

  SELECT array_agg(c)
    INTO _nonkey_cols
  FROM unnest(_cols) AS c
  WHERE NOT (c = ANY(_key_cols));

  IF _nonkey_cols IS NOT NULL THEN
    FOREACH _col IN ARRAY _nonkey_cols LOOP
      _update_list := _update_list
        || format('%I = COALESCE(EXCLUDED.%I, %I.%I),', _col, _col, _table, _col);
    END LOOP;
    _update_list := rtrim(_update_list, ',');
  END IF;

  _sql := format($query$
    WITH src AS (
      SELECT *
      FROM jsonb_populate_recordset(NULL::public.%I, %L::jsonb)
    ),
    ins AS (
      INSERT INTO public.%I (%s)
      SELECT %s FROM src
      ON CONFLICT (%s) DO UPDATE SET %s
      RETURNING (xmax = 0) AS inserted
    )
    SELECT
      COALESCE(SUM(CASE WHEN inserted THEN 1 ELSE 0 END), 0)::int,
      COALESCE(SUM(CASE WHEN inserted THEN 0 ELSE 1 END), 0)::int
    FROM ins
  $query$,
    _table,
    _rows::text,
    _table,
    _insert_list,
    _insert_list,
    _conflict_target,
    COALESCE(
      NULLIF(_update_list, ''),
      format('%I = EXCLUDED.%I', _key_cols[1], _key_cols[1])
    )
  );

  EXECUTE _sql INTO _inserted, _updated;

  RETURN jsonb_build_object('inserted', _inserted, 'updated', _updated);
END;
$function$;

-- Keep existing user-facing RPCs callable while putting pg_temp last.
ALTER FUNCTION public.auto_backup_tick() SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.claim_active_session(text, text) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.create_order(jsonb, text) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.create_restore_point(text, text, text) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.current_org_id() SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.delete_restore_point(uuid) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.import_capture_snapshot(uuid, text, text[], jsonb) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.import_undo_job(uuid) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.reindex_search(integer) SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.restore_system_point(uuid) SET search_path TO 'public', 'pg_temp';

-- Onyx ingest runs only with its server-side service-role client.
REVOKE ALL PRIVILEGES ON TABLE public.onyx_rate_limit FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.onyx_rate_check(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.onyx_rate_check(text, integer) TO service_role;

DROP POLICY IF EXISTS onyx_rate_limit_service_role_access ON public.onyx_rate_limit;
CREATE POLICY onyx_rate_limit_service_role_access
  ON public.onyx_rate_limit
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);
GRANT ALL PRIVILEGES ON TABLE public.onyx_rate_limit TO service_role;

DO $verify$
BEGIN
  IF has_function_privilege('anon', 'public.onyx_rate_check(text,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.onyx_rate_check(text,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'onyx_rate_check_client_execution_must_be_revoked';
  END IF;

  IF NOT has_function_privilege('service_role', 'public.onyx_rate_check(text,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'onyx_rate_check_service_role_execution_missing';
  END IF;

  IF has_table_privilege('anon', 'public.onyx_rate_limit', 'SELECT')
     OR has_table_privilege('anon', 'public.onyx_rate_limit', 'INSERT')
     OR has_table_privilege('anon', 'public.onyx_rate_limit', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.onyx_rate_limit', 'SELECT')
     OR has_table_privilege('authenticated', 'public.onyx_rate_limit', 'INSERT')
     OR has_table_privilege('authenticated', 'public.onyx_rate_limit', 'UPDATE') THEN
    RAISE EXCEPTION 'onyx_rate_limit_direct_client_privileges_remain';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'public.import_upsert_chunk(text,jsonb,text)'::regprocedure
      AND p.proconfig @> ARRAY['search_path=public, pg_temp']
  ) THEN
    RAISE EXCEPTION 'import_upsert_chunk_search_path_not_hardened';
  END IF;

  -- Reject a crafted SQL fragment before the import function reaches any write.
  BEGIN
    PERFORM public.import_upsert_chunk(
      'products',
      '[{"sku":"__security_probe__"}]'::jsonb,
      'sku) DO NOTHING; --'
    );
    RAISE EXCEPTION 'unsafe_conflict_target_was_accepted';
  EXCEPTION
    WHEN OTHERS THEN
      IF SQLERRM <> 'invalid_import_conflict_target' THEN
        RAISE;
      END IF;
  END;
END;
$verify$;

COMMIT;
