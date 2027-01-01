-- Install the atomic pricing RPC required by Pricing Engine and price imports.
-- Preserve the latest verified stock_known-aware import RPC and enforce the
-- dedicated pricing permission inside its SECURITY DEFINER boundary.
BEGIN;

CREATE TABLE IF NOT EXISTS public.pricing_apply_batches (
  organization_id text NOT NULL,
  batch_id uuid NOT NULL,
  request_hash text NOT NULL,
  row_count integer NOT NULL CHECK (row_count > 0 AND row_count <= 500),
  changed_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, batch_id)
);

ALTER TABLE public.pricing_apply_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pricing_apply_batches FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.import_upsert_chunk(_table text, _rows jsonb, _on_conflict text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _org text:=public.current_org_id(); _cols text[]; _key_cols text[]; _nonkey_cols text[]; _col text;
  _sql text; _insert_list text:=''; _update_list text:=''; _conflict_target text; _inserted int:=0; _updated int:=0;
  _cross_org_conflict boolean:=false; _join text; _skipped int:=0;
  _active_job uuid; _active_status text; _locked_by uuid;
  _allowed text[]:=ARRAY['ai_products_snapshot','ai_customers_snapshot','ai_stock_snapshot','ai_sales_snapshot',
    'ai_purchases_snapshot','ai_stock_movements_snapshot','ai_supplier_obligations_snapshot',
    'ai_customer_receivables_snapshot','ai_cashiers_snapshot','products','categories','product_prices'];
BEGIN
  IF auth.uid() IS NULL THEN
    IF COALESCE(auth.role(),'')<>'service_role' THEN RAISE EXCEPTION 'unauthorized_import' USING ERRCODE='42501'; END IF;
    _org:='default';
  ELSIF NOT public.can_run_import(auth.uid()) THEN RAISE EXCEPTION 'unauthorized_import' USING ERRCODE='42501';
  END IF;
  IF NOT(_table=ANY(_allowed)) THEN RAISE EXCEPTION 'import_upsert_chunk: table % not allowed',_table USING ERRCODE='22023'; END IF;
  -- Import permission alone is insufficient for price writes through SECURITY DEFINER.
  IF _table = 'product_prices'
     AND auth.uid() IS NOT NULL
     AND NOT public.can_edit_prices(auth.uid()) THEN
    RAISE EXCEPTION 'pricing_permission_denied' USING ERRCODE='42501';
  END IF;

  -- Lock the owning job row. The cancellation RPC locks the same row first.
  IF auth.uid() IS NOT NULL THEN
    SELECT j.id, j.status, l.locked_by
      INTO _active_job, _active_status, _locked_by
    FROM public.import_locks l
    JOIN public.import_jobs j
      ON j.id=l.job_id
     AND j.organization_id=l.organization_id
    WHERE l.table_name=_table
      AND l.organization_id=_org
    FOR UPDATE OF j;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'import_lock_not_found' USING ERRCODE='P0002';
    END IF;
    IF _locked_by IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION 'import_lock_owner_mismatch' USING ERRCODE='42501';
    END IF;
    IF _active_status IS DISTINCT FROM 'running' THEN
      RAISE EXCEPTION 'import_job_not_running' USING ERRCODE='23514';
    END IF;
  END IF;

  IF _rows IS NULL OR jsonb_typeof(_rows)<>'array' THEN RAISE EXCEPTION 'invalid_import_rows' USING ERRCODE='22023'; END IF;
  IF jsonb_array_length(_rows)=0 THEN RETURN jsonb_build_object('inserted',0,'updated',0); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(_rows)e(value) WHERE jsonb_typeof(e.value)<>'object')
  THEN RAISE EXCEPTION 'invalid_import_row' USING ERRCODE='22023'; END IF;

  -- Reject explicitly supplied negative or non-numeric product balances. NULL or
  -- absent stock means "not supplied", not a trusted zero. Numeric strings are
  -- accepted for older spreadsheet clients, but the value must still be finite
  -- and non-negative before the product row can be written.
  IF _table = 'products' AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_rows) AS product_row(value)
    WHERE product_row.value ? 'stock'
      AND jsonb_typeof(product_row.value->'stock') <> 'null'
      AND CASE
        WHEN jsonb_typeof(product_row.value->'stock') = 'number' THEN
          (product_row.value->>'stock')::numeric < 0
        WHEN jsonb_typeof(product_row.value->'stock') = 'string' THEN
          CASE
            WHEN btrim(product_row.value->>'stock') ~ '^[0-9]+([.][0-9]+)?$'
              THEN btrim(product_row.value->>'stock')::numeric < 0
            ELSE true
          END
        ELSE true
      END
  ) THEN
    RAISE EXCEPTION 'product_stock_quantity_invalid'
      USING ERRCODE = '22023';
  END IF;

  -- Ignore client-supplied stock_known. Derive it from the actual row payload so
  -- older app builds that send an explicit balance also set the safe marker.
  -- New products without a balance are inserted as unknown (false).
  IF _table = 'products' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_set(
          e.value,
          '{stock_known}',
          to_jsonb(
            e.value ? 'stock'
            AND jsonb_typeof(e.value->'stock') IN ('number','string')
            AND CASE
              WHEN jsonb_typeof(e.value->'stock') = 'number'
                THEN (e.value->>'stock')::numeric >= 0
              WHEN jsonb_typeof(e.value->'stock') = 'string'
                THEN btrim(e.value->>'stock') ~ '^[0-9]+([.][0-9]+)?$'
              ELSE false
            END
          ),
          true
        )
      ),
      '[]'::jsonb
    )
    INTO _rows
    FROM jsonb_array_elements(_rows) AS e(value);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_set(e.value,'{organization_id}',to_jsonb(_org),true)),'[]'::jsonb)
  INTO _rows FROM jsonb_array_elements(_rows)e(value);
  SELECT array_agg(k.key ORDER BY k.key) INTO _cols FROM jsonb_object_keys(_rows->0)k(key);
  IF _cols IS NULL OR cardinality(_cols)=0 THEN RETURN jsonb_build_object('inserted',0,'updated',0); END IF;
  IF _on_conflict IS NULL OR _on_conflict !~ '^[a-z_][a-z0-9_]*(,[a-z_][a-z0-9_]*)*$'
  THEN RAISE EXCEPTION 'invalid_import_conflict_target' USING ERRCODE='22023'; END IF;
  _key_cols:=string_to_array(_on_conflict,',');
  IF cardinality(_key_cols)=0 OR NOT(_key_cols<@_cols) THEN RAISE EXCEPTION 'invalid_import_conflict_columns' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(
    SELECT 1 FROM pg_index i WHERE i.indrelid=format('public.%I',_table)::regclass AND i.indisunique
      AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnkeyatts=cardinality(_key_cols)
      AND ARRAY(SELECT a.attname::text FROM unnest(i.indkey) WITH ORDINALITY AS key_col(attnum,ord)
        JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=key_col.attnum
        WHERE key_col.ord<=i.indnkeyatts ORDER BY key_col.ord)=_key_cols
  ) THEN RAISE EXCEPTION 'import_conflict_target_not_unique' USING ERRCODE='22023'; END IF;
  SELECT string_agg(format('dst.%I IS NOT DISTINCT FROM src.%I',k,k),' AND ') INTO _join FROM unnest(_key_cols)k;
  _sql:=format('SELECT EXISTS(SELECT 1 FROM public.%I dst JOIN jsonb_populate_recordset(NULL::public.%I,$1) src ON %s WHERE dst.organization_id<>$2)',_table,_table,_join);
  EXECUTE _sql INTO _cross_org_conflict USING _rows,_org;
  IF _cross_org_conflict THEN RAISE EXCEPTION 'import_unique_key_conflict_cross_organization' USING ERRCODE='23505'; END IF;
  SELECT string_agg(format('%I',k.column_name),', ' ORDER BY k.ordinality) INTO _conflict_target
  FROM unnest(_key_cols) WITH ORDINALITY k(column_name,ordinality);
  FOREACH _col IN ARRAY _cols LOOP _insert_list:=_insert_list||format('%I,',_col); END LOOP;
  _insert_list:=rtrim(_insert_list,',');
  SELECT array_agg(c) INTO _nonkey_cols FROM unnest(_cols)c WHERE NOT(c=ANY(_key_cols)) AND c<>'organization_id';
  IF _nonkey_cols IS NOT NULL THEN
    FOREACH _col IN ARRAY _nonkey_cols LOOP
      IF _table = 'products' AND _col = 'stock_known' THEN
        -- On UPDATE, only a valid explicit quantity may advance false -> true.
        -- An omitted/unknown quantity must preserve the existing verification.
        _update_list:=_update_list||'stock_known=CASE WHEN EXCLUDED.stock_known IS TRUE THEN TRUE ELSE dst.stock_known END,';
      ELSE
        _update_list:=_update_list||format('%I=COALESCE(EXCLUDED.%I,dst.%I),',_col,_col,_col);
      END IF;
    END LOOP;
    _update_list:=rtrim(_update_list,',');
  END IF;
  _sql:=format($query$
    WITH src AS(SELECT * FROM jsonb_populate_recordset(NULL::public.%I,$1::jsonb)),
    ins AS(INSERT INTO public.%I AS dst(%s) SELECT %s FROM src
      ON CONFLICT(%s) DO UPDATE SET %s
      WHERE dst.organization_id=EXCLUDED.organization_id
      RETURNING(xmax=0) AS inserted)
    SELECT COALESCE(SUM(CASE WHEN inserted THEN 1 ELSE 0 END),0)::int,
           COALESCE(SUM(CASE WHEN inserted THEN 0 ELSE 1 END),0)::int,
           ((SELECT count(*) FROM src)-(SELECT count(*) FROM ins))::int FROM ins
  $query$,_table,_table,_insert_list,_insert_list,_conflict_target,
    COALESCE(NULLIF(_update_list,''),format('%I=EXCLUDED.%I',_key_cols[1],_key_cols[1])));
  EXECUTE _sql INTO _inserted,_updated,_skipped USING _rows;
  IF _skipped>0 THEN RAISE EXCEPTION 'import_unique_key_conflict_cross_organization' USING ERRCODE='23505'; END IF;

  -- Persist progress with the data mutation before releasing the job-row lock.
  IF _active_job IS NOT NULL THEN
    UPDATE public.import_jobs
       SET rows_inserted=COALESCE(rows_inserted,0)+_inserted,
           rows_updated=COALESCE(rows_updated,0)+_updated,
           resume_cursor=GREATEST(COALESCE(resume_cursor,0),1),
           updated_at=clock_timestamp()
     WHERE id=_active_job
       AND organization_id=_org
       AND status='running';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'import_job_not_running' USING ERRCODE='23514';
    END IF;
  END IF;

  RETURN jsonb_build_object('inserted',_inserted,'updated',_updated);
END;
$function$;


REVOKE EXECUTE ON FUNCTION public.import_upsert_chunk(text,jsonb,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_upsert_chunk(text,jsonb,text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.apply_pricing_batch(
  _batch_id uuid,
  _rows jsonb,
  _source text DEFAULT 'engine',
  _reason text DEFAULT NULL
)
RETURNS TABLE(applied integer, replayed boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text;
  _source_value text := COALESCE(NULLIF(btrim(_source), ''), 'engine');
  _reason_value text := NULLIF(btrim(_reason), '');
  _request_hash text;
  _inserted integer;
  _existing_hash text;
  _existing_count integer;
  _row jsonb;
  _product_id uuid;
  _tier public.customer_tier;
  _old_price numeric;
  _has_old_price boolean;
  _new_price numeric;
  _rule_id uuid;
  _current_price numeric;
  _is_locked boolean;
  _changed integer;
  _applied integer := 0;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT p.organization_id
    INTO _org
  FROM public.profiles p
  WHERE p.id = _uid;

  IF _org IS NULL OR btrim(_org) = '' THEN
    RAISE EXCEPTION 'organization_not_assigned' USING ERRCODE = '42501';
  END IF;

  IF NOT public.can_edit_prices(_uid) THEN
    RAISE EXCEPTION 'pricing_permission_denied' USING ERRCODE = '42501';
  END IF;

  IF _batch_id IS NULL THEN
    RAISE EXCEPTION 'pricing_batch_id_required' USING ERRCODE = '22023';
  END IF;

  IF _rows IS NULL
     OR jsonb_typeof(_rows) <> 'array'
     OR jsonb_array_length(_rows) = 0
     OR jsonb_array_length(_rows) > 500 THEN
    RAISE EXCEPTION 'pricing_batch_rows_invalid' USING ERRCODE = '22023';
  END IF;

  IF length(_source_value) > 80
     OR (_reason_value IS NOT NULL AND length(_reason_value) > 500) THEN
    RAISE EXCEPTION 'pricing_batch_metadata_invalid' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_rows) AS e(value)
    WHERE jsonb_typeof(e.value) <> 'object'
  ) THEN
    RAISE EXCEPTION 'pricing_batch_row_invalid' USING ERRCODE = '22023';
  END IF;

  _request_hash := md5(jsonb_build_object(
    'rows', _rows,
    'source', _source_value,
    'reason', _reason_value
  )::text);

  -- Reserve the idempotency key first. A concurrent replay waits here and
  -- returns the committed result instead of attempting a second write.
  INSERT INTO public.pricing_apply_batches (
    organization_id, batch_id, request_hash, row_count, changed_by
  )
  VALUES (_org, _batch_id, _request_hash, jsonb_array_length(_rows), _uid)
  ON CONFLICT (organization_id, batch_id) DO NOTHING;

  GET DIAGNOSTICS _inserted = ROW_COUNT;

  IF _inserted = 0 THEN
    SELECT b.request_hash, b.row_count
      INTO _existing_hash, _existing_count
    FROM public.pricing_apply_batches b
    WHERE b.organization_id = _org
      AND b.batch_id = _batch_id
    FOR UPDATE;

    IF _existing_hash IS DISTINCT FROM _request_hash THEN
      RAISE EXCEPTION 'pricing_batch_id_reused_with_different_payload'
        USING ERRCODE = '23505';
    END IF;

    applied := _existing_count;
    replayed := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(_rows) AS e(value)
    GROUP BY e.value->>'product_id', e.value->>'tier'
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'pricing_batch_duplicate_product_tier'
      USING ERRCODE = '22023';
  END IF;

  -- Product locks serialize competing writes even when the target tier row
  -- does not exist yet. All rows and all side effects remain in this transaction.
  FOR _row IN
    SELECT e.value
    FROM jsonb_array_elements(_rows) AS e(value)
    ORDER BY e.value->>'product_id', e.value->>'tier'
  LOOP
    _product_id := NULLIF(_row->>'product_id', '')::uuid;
    _tier := NULLIF(_row->>'tier', '')::public.customer_tier;
    _has_old_price := COALESCE(
      _row ? 'old_price'
      AND jsonb_typeof(_row->'old_price') <> 'null'
      AND NULLIF(_row->>'old_price', '') IS NOT NULL,
      false
    );
    _old_price := CASE
      WHEN _has_old_price THEN NULLIF(_row->>'old_price', '')::numeric
      ELSE NULL
    END;
    _new_price := NULLIF(_row->>'new_price', '')::numeric;
    _rule_id := NULLIF(_row->>'rule_id', '')::uuid;

    IF _product_id IS NULL OR _tier IS NULL
       OR _new_price IS NULL
       OR _new_price <= 0
       OR _new_price::text IN ('NaN', 'Infinity', '-Infinity')
       OR (
         _has_old_price
         AND (
           _old_price IS NULL
           OR _old_price::text IN ('NaN', 'Infinity', '-Infinity')
         )
       ) THEN
      RAISE EXCEPTION 'pricing_value_invalid' USING ERRCODE = '22023';
    END IF;

    PERFORM 1
    FROM public.products p
    WHERE p.id = _product_id
      AND p.organization_id = _org
      AND p.deleted_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'pricing_product_not_found_or_wrong_organization'
        USING ERRCODE = 'P0002';
    END IF;

    _current_price := 0;
    _is_locked := false;

    SELECT pp.price, pp.is_locked
      INTO _current_price, _is_locked
    FROM public.product_prices pp
    WHERE pp.product_id = _product_id
      AND pp.tier = _tier
      AND pp.organization_id = _org
    FOR UPDATE;

    -- SELECT INTO sets targets to NULL when no row exists, even after the
    -- zero initialization above. A missing tier is a real zero-price baseline.
    IF _current_price IS NULL THEN
      _current_price := 0;
      _is_locked := false;
    END IF;

    IF _is_locked IS TRUE THEN
      RAISE EXCEPTION 'pricing_price_locked'
        USING ERRCODE = '55000';
    END IF;

    IF _has_old_price
       AND round(COALESCE(_current_price, 0), 2)
           IS DISTINCT FROM round(_old_price, 2) THEN
      RAISE EXCEPTION 'pricing_stale_preview'
        USING ERRCODE = '40001';
    END IF;
    -- Imports omit old_price and read the baseline under the product/price row lock.
    -- Pricing Engine previews supply old_price and retain stale-preview protection.
    _old_price := COALESCE(_current_price, 0);

    IF _rule_id IS NOT NULL AND NOT EXISTS (
      SELECT 1
      FROM public.pricing_rules r
      WHERE r.id = _rule_id
        AND r.organization_id = _org
    ) THEN
      RAISE EXCEPTION 'pricing_rule_not_found_or_wrong_organization'
        USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO public.product_prices (
      product_id, tier, price, organization_id
    )
    VALUES (_product_id, _tier, round(_new_price, 2), _org)
    ON CONFLICT (product_id, tier)
    DO UPDATE SET price = EXCLUDED.price
    WHERE public.product_prices.organization_id = _org;

    GET DIAGNOSTICS _changed = ROW_COUNT;
    IF _changed <> 1 THEN
      RAISE EXCEPTION 'pricing_price_write_not_confirmed';
    END IF;

    INSERT INTO public.price_change_log (
      product_id, tier, old_price, new_price, source, rule_id,
      batch_id, reason, changed_by, organization_id
    )
    VALUES (
      _product_id, _tier, _old_price, round(_new_price, 2), _source_value,
      _rule_id, _batch_id, _reason_value, _uid, _org
    );

    _applied := _applied + 1;
  END LOOP;

  INSERT INTO public.audit_logs (
    actor_id, action, entity, entity_id, meta, organization_id
  )
  VALUES (
    _uid,
    'pricing_apply',
    'product_prices',
    _batch_id::text,
    jsonb_build_object(
      'batch_id', _batch_id,
      'rows', _applied,
      'source', _source_value,
      'reason', _reason_value
    ),
    _org
  );

  applied := _applied;
  replayed := false;
  RETURN NEXT;
END;
$function$;



REVOKE EXECUTE ON FUNCTION public.apply_pricing_batch(uuid, jsonb, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.apply_pricing_batch(uuid, jsonb, text, text)
  TO authenticated;

DO $assert$
BEGIN
  IF to_regprocedure('public.apply_pricing_batch(uuid,jsonb,text,text)') IS NULL THEN
    RAISE EXCEPTION 'apply_pricing_batch_missing_after_migration';
  END IF;
  IF has_function_privilege(
    'anon', 'public.apply_pricing_batch(uuid,jsonb,text,text)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'anon_must_not_execute_apply_pricing_batch';
  END IF;
  IF NOT has_function_privilege(
    'authenticated', 'public.apply_pricing_batch(uuid,jsonb,text,text)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated_apply_pricing_batch_grant_missing';
  END IF;
  IF has_function_privilege(
    'anon', 'public.import_upsert_chunk(text,jsonb,text)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'anon_must_not_execute_import_upsert_chunk';
  END IF;
  IF NOT has_function_privilege(
    'authenticated', 'public.import_upsert_chunk(text,jsonb,text)', 'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated_import_upsert_chunk_grant_missing';
  END IF;
END;
$assert$;

COMMIT;
NOTIFY pgrst, 'reload schema';
