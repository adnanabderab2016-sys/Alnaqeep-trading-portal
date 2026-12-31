-- Trust stock only when the product import carries an explicit valid quantity.
-- Older clients may send products.stock without the newer stock_known column.
-- The server derives the marker and preserves previously-known stock on catalog-only
-- updates. Missing/invalid stock is never converted into a trusted zero.
BEGIN;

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

COMMIT;
