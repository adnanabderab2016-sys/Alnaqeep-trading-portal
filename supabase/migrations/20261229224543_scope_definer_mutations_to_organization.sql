-- Tenant-scoped SECURITY DEFINER hardening.
-- Generated from the successfully applied Supabase schema for reproducibility.
BEGIN;

ALTER TABLE public.import_locks DROP CONSTRAINT IF EXISTS import_locks_pkey;
ALTER TABLE public.import_locks
  ADD CONSTRAINT import_locks_pkey PRIMARY KEY (organization_id, table_name);

CREATE OR REPLACE VIEW public.ai_stock_latest_by_sku WITH (security_invoker=true) AS
 WITH latest AS (
         SELECT DISTINCT ON (s.sku, s.warehouse) s.sku,
            s.warehouse,
            s.quantity,
            s.created_at
           FROM ai_stock_snapshot s
          WHERE s.organization_id = current_org_id()
          ORDER BY s.sku, s.warehouse, s.created_at DESC
        )
 SELECT sku,
    sum(COALESCE(quantity, 0::numeric)) AS total_qty,
    max(created_at) AS last_snapshot
   FROM latest
  GROUP BY sku;;

CREATE OR REPLACE FUNCTION public.apply_ai_stock_sync()
 RETURNS TABLE(snapshot_id uuid, updated integer, unchanged integer, unmatched integer, ambiguous integer, matched integer, changes jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _snap_id uuid;
  _changes jsonb; _updated int:=0; _matched int:=0; _unchanged int:=0; _unmatched int:=0; _ambiguous int:=0;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  WITH latest AS (
    SELECT DISTINCT ON (s.sku,s.warehouse) s.sku,s.warehouse,s.quantity,s.created_at
    FROM public.ai_stock_snapshot s WHERE s.organization_id=_org
    ORDER BY s.sku,s.warehouse,s.created_at DESC
  ),
  src AS (SELECT sku,sum(COALESCE(quantity,0)) total_qty FROM latest GROUP BY sku),
  candidates AS (
    SELECT s.sku ai_sku,s.total_qty,p.id product_id,p.sku p_sku,p.name p_name,p.stock p_stock
    FROM src s LEFT JOIN public.products p
      ON p.organization_id=_org AND p.deleted_at IS NULL
     AND ((p.sku IS NOT NULL AND p.sku=s.sku) OR (p.barcode IS NOT NULL AND p.barcode=s.sku))
  ),
  counts AS (SELECT ai_sku,count(product_id) match_count FROM candidates GROUP BY ai_sku),
  joined AS (SELECT c.*,cn.match_count FROM candidates c JOIN counts cn ON cn.ai_sku=c.ai_sku),
  to_update AS (
    SELECT product_id,p_sku,p_name,p_stock old_stock,floor(COALESCE(total_qty,0))::int new_stock
    FROM joined WHERE product_id IS NOT NULL AND match_count=1
      AND floor(COALESCE(total_qty,0))::int IS DISTINCT FROM COALESCE(p_stock,0)
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',product_id,'sku',p_sku,'name',p_name,'old',old_stock,'new',new_stock)),'[]'::jsonb)
  INTO _changes FROM to_update;

  WITH latest AS (
    SELECT DISTINCT ON (s.sku,s.warehouse) s.sku,s.warehouse,s.quantity,s.created_at
    FROM public.ai_stock_snapshot s WHERE s.organization_id=_org
    ORDER BY s.sku,s.warehouse,s.created_at DESC
  ),
  src AS (SELECT sku,sum(COALESCE(quantity,0)) total_qty FROM latest GROUP BY sku),
  candidates AS (
    SELECT s.sku ai_sku,s.total_qty,p.id product_id,p.stock p_stock
    FROM src s LEFT JOIN public.products p
      ON p.organization_id=_org AND p.deleted_at IS NULL
     AND ((p.sku IS NOT NULL AND p.sku=s.sku) OR (p.barcode IS NOT NULL AND p.barcode=s.sku))
  ),
  counts AS (SELECT ai_sku,count(product_id) match_count FROM candidates GROUP BY ai_sku),
  joined AS (SELECT c.*,cn.match_count FROM candidates c JOIN counts cn ON cn.ai_sku=c.ai_sku)
  SELECT count(*) FILTER(WHERE product_id IS NOT NULL AND match_count=1 AND floor(COALESCE(total_qty,0))::int IS DISTINCT FROM COALESCE(p_stock,0))::int,
         count(*) FILTER(WHERE product_id IS NOT NULL AND match_count=1)::int,
         count(*) FILTER(WHERE product_id IS NOT NULL AND match_count=1 AND floor(COALESCE(total_qty,0))::int=COALESCE(p_stock,0))::int,
         count(*) FILTER(WHERE product_id IS NULL)::int,
         (SELECT count(DISTINCT ai_sku) FROM joined WHERE match_count>1)::int
  INTO _updated,_matched,_unchanged,_unmatched,_ambiguous FROM joined;

  INSERT INTO public.stock_sync_snapshots(created_by,summary,changes,organization_id)
  VALUES(_uid,jsonb_build_object('updated',_updated,'matched',_matched,'unchanged',_unchanged,'unmatched',_unmatched,'ambiguous',_ambiguous),_changes,_org)
  RETURNING id INTO _snap_id;
  UPDATE public.products p SET stock=(c->>'new')::int,updated_at=now()
  FROM jsonb_array_elements(_changes) c
  WHERE p.id=(c->>'product_id')::uuid AND p.organization_id=_org;
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,meta,organization_id)
  VALUES(_uid,'ai_stock_sync_apply','stock_sync_snapshot',_snap_id::text,
    jsonb_build_object('updated',_updated,'matched',_matched,'unchanged',_unchanged,'unmatched',_unmatched,'ambiguous',_ambiguous),_org);
  snapshot_id:=_snap_id; updated:=_updated; unchanged:=_unchanged; unmatched:=_unmatched; ambiguous:=_ambiguous; matched:=_matched; changes:=_changes;
  RETURN NEXT;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.archive_user(_user_id uuid, _reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _actor uuid:=auth.uid(); _org text:=public.current_org_id(); _changed integer;
BEGIN
  IF _actor IS NULL OR NOT(public.is_admin_any(_actor) OR public.can_manage_customers(_actor))
  THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  UPDATE public.profiles SET is_active=false,archived_at=now()
  WHERE id=_user_id AND organization_id=_org AND archived_at IS NULL;
  GET DIAGNOSTICS _changed=ROW_COUNT;
  IF _changed<>1 THEN RAISE EXCEPTION 'target_user_not_found_or_already_archived' USING ERRCODE='P0002'; END IF;
  DELETE FROM public.user_roles ur WHERE ur.user_id=_user_id AND ur.role<>'customer'
  AND EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=ur.user_id AND p.organization_id=_org);
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,meta,organization_id)
  VALUES(_actor,'archive_user','profile',_user_id::text,jsonb_build_object('reason',_reason),_org);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.auto_backup_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _hours integer; _last timestamptz; _id uuid;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(MAX(backup_frequency_hours),24) INTO _hours FROM public.admin_settings;
  IF _hours IS NULL OR _hours<1 THEN RETURN jsonb_build_object('created',false,'reason','disabled'); END IF;
  SELECT MAX(created_at) INTO _last FROM public.system_restore_points WHERE kind='auto' AND organization_id=_org;
  IF _last IS NOT NULL AND _last>now()-make_interval(hours=>_hours)
  THEN RETURN jsonb_build_object('created',false,'next_due',_last+make_interval(hours=>_hours)); END IF;
  _id:=public.create_restore_point('نسخة احتياطية آلية','أُنشئت تلقائيًا حسب جدول النسخ الاحتياطي','auto');
  RETURN jsonb_build_object('created',true,'id',_id);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.create_restore_point(_label text, _note text DEFAULT NULL::text, _kind text DEFAULT 'manual'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _id uuid; _payload jsonb:='{}'::jsonb;
  _t text; _rows jsonb; _count integer:=0;
  _tables text[]:=ARRAY['products','categories','product_prices','pricing_rules','offer_items','admin_settings'];
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized_restore_point' USING ERRCODE='42501'; END IF;
  FOREACH _t IN ARRAY _tables LOOP
    IF _t='admin_settings' THEN
      IF public.is_system_admin(_uid) THEN
        EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(t)),''[]''::jsonb) FROM public.admin_settings t' INTO _rows;
      ELSE _rows:='[]'::jsonb; END IF;
    ELSE
      EXECUTE format('SELECT COALESCE(jsonb_agg(to_jsonb(t)),''[]''::jsonb) FROM public.%I t WHERE t.organization_id=$1',_t)
      INTO _rows USING _org;
    END IF;
    _payload:=_payload||jsonb_build_object(_t,_rows);
    _count:=_count+jsonb_array_length(_rows);
  END LOOP;
  INSERT INTO public.system_restore_points(label,note,kind,payload,rows_count,created_by,organization_id)
  VALUES(COALESCE(NULLIF(trim(_label),''),'نقطة استعادة'),_note,COALESCE(_kind,'manual'),_payload,_count,_uid,_org)
  RETURNING id INTO _id;
  RETURN _id;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.decide_device_request(_request_id uuid, _approve boolean, _reason text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _req public.device_change_requests%ROWTYPE;
BEGIN
  IF _uid IS NULL OR NOT(public.is_admin_any(_uid) OR public.can_manage_customers(_uid))
  THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT r.* INTO _req FROM public.device_change_requests r
  JOIN public.profiles p ON p.id=r.user_id AND p.organization_id=_org
  WHERE r.id=_request_id FOR UPDATE OF r;
  IF NOT FOUND THEN RAISE EXCEPTION 'request_not_found' USING ERRCODE='P0002'; END IF;
  IF _req.status<>'pending' THEN RETURN _req.status; END IF;
  IF _approve THEN
    DELETE FROM public.user_devices WHERE user_id=_req.user_id;
    INSERT INTO public.user_devices(user_id,device_id,device_label,user_agent)
    VALUES(_req.user_id,_req.device_id,_req.device_label,_req.user_agent);
    UPDATE public.device_change_requests SET status='approved',decided_by=_uid,decided_at=now(),decision_reason=_reason
    WHERE id=_request_id AND user_id=_req.user_id;
    UPDATE public.device_change_requests SET status='rejected',decided_by=_uid,decided_at=now(),decision_reason='تم اعتماد جهاز آخر'
    WHERE user_id=_req.user_id AND status='pending';
    INSERT INTO public.notifications(audience,user_id,title,body)
    VALUES('user',_req.user_id,'تم اعتماد جهازك الجديد','يمكنك الآن تسجيل الدخول من جهازك الجديد.');
  ELSE
    UPDATE public.device_change_requests SET status='rejected',decided_by=_uid,decided_at=now(),decision_reason=_reason
    WHERE id=_request_id AND user_id=_req.user_id;
    INSERT INTO public.notifications(audience,user_id,title,body)
    VALUES('user',_req.user_id,'تم رفض طلب تغيير الجهاز',COALESCE(_reason,'يرجى التواصل مع إدارة المتجر.'));
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,meta,organization_id)
  VALUES(_uid,CASE WHEN _approve THEN 'device_change_approved' ELSE 'device_change_rejected' END,
    'device_change_request',_request_id::text,
    jsonb_build_object('user_id',_req.user_id,'device_id',_req.device_id,'reason',_reason),_org);
  RETURN CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.delete_restore_point(_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _deleted integer;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized_restore_point_delete' USING ERRCODE='42501'; END IF;
  DELETE FROM public.system_restore_points WHERE id=_id AND organization_id=_org;
  GET DIAGNOSTICS _deleted=ROW_COUNT;
  IF _deleted<>1 THEN RAISE EXCEPTION 'restore_point_not_found' USING ERRCODE='P0002'; END IF;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_acquire_lock(_table text, _job uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _existing uuid;
BEGIN
  IF _uid IS NULL OR NOT public.can_run_import(_uid) THEN RAISE EXCEPTION 'unauthorized_import' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.import_jobs j WHERE j.id=_job AND j.organization_id=_org)
  THEN RAISE EXCEPTION 'import_job_not_found' USING ERRCODE='P0002'; END IF;
  SELECT l.job_id INTO _existing FROM public.import_locks l
  WHERE l.table_name=_table AND l.organization_id=_org FOR UPDATE;
  IF _existing IS NULL THEN
    INSERT INTO public.import_locks(table_name,job_id,locked_by,organization_id)
    VALUES(_table,_job,_uid,_org) ON CONFLICT(organization_id,table_name) DO NOTHING;
    SELECT l.job_id INTO _existing FROM public.import_locks l
    WHERE l.table_name=_table AND l.organization_id=_org;
  END IF;
  RETURN _existing=_job;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_capture_snapshot(_job uuid, _table text, _key_cols text[], _keys jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _org text:=public.current_org_id();
  _allowed text[]:=ARRAY['products','categories','product_prices','ai_products_snapshot','ai_customers_snapshot',
    'ai_stock_snapshot','ai_sales_snapshot','ai_purchases_snapshot','ai_stock_movements_snapshot',
    'ai_supplier_obligations_snapshot','ai_customer_receivables_snapshot','ai_cashiers_snapshot'];
  _cond text; _sql text; _existing jsonb; _n integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_run_import(auth.uid()) THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501'; END IF;
  IF NOT(_table=ANY(_allowed)) THEN RAISE EXCEPTION 'table_not_allowed' USING ERRCODE='22023'; END IF;
  IF _key_cols IS NULL OR cardinality(_key_cols)=0 OR EXISTS(SELECT 1 FROM unnest(_key_cols) k WHERE k !~ '^[a-z_][a-z0-9_]*$')
  THEN RAISE EXCEPTION 'invalid_import_key_columns' USING ERRCODE='22023'; END IF;
  IF _keys IS NULL OR jsonb_typeof(_keys)<>'array' THEN RAISE EXCEPTION 'invalid_import_keys' USING ERRCODE='22023'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.import_jobs j WHERE j.id=_job AND j.organization_id=_org)
  THEN RAISE EXCEPTION 'import_job_not_found' USING ERRCODE='P0002'; END IF;
  IF jsonb_array_length(_keys)=0 THEN RETURN 0; END IF;
  SELECT string_agg(format('t.%I::text IS NOT DISTINCT FROM (k.value->>%L)',c,c),' AND ') INTO _cond FROM unnest(_key_cols)c;
  _sql:=format('SELECT COALESCE(jsonb_agg(to_jsonb(t)),''[]''::jsonb) FROM public.%I t WHERE t.organization_id=$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements($1) k WHERE %s)',_table,_cond);
  EXECUTE _sql INTO _existing USING _keys,_org;
  _n:=jsonb_array_length(_existing);
  INSERT INTO public.import_snapshots(job_id,table_name,rows_backed_up,payload,organization_id)
  VALUES(_job,_table,_n,jsonb_build_object('key_cols',to_jsonb(_key_cols),'keys',_keys,'existing',_existing),_org);
  RETURN _n;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_job_finalize(_job uuid, _status text, _stats jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _org text:=public.current_org_id(); _updated integer;
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_run_import(auth.uid()) THEN RAISE EXCEPTION 'unauthorized_import' USING ERRCODE='42501'; END IF;
  IF _status NOT IN('queued','running','completed','failed','cancelled','dry_run','rolled_back') THEN RAISE EXCEPTION 'invalid_import_status' USING ERRCODE='22023'; END IF;
  UPDATE public.import_jobs SET status=_status,
    finished_at=CASE WHEN _status IN('completed','failed','cancelled','dry_run','rolled_back') THEN now() ELSE finished_at END,
    duration_ms=COALESCE((_stats->>'duration_ms')::int,duration_ms),
    rows_read=COALESCE((_stats->>'rows_read')::int,rows_read),
    rows_inserted=COALESCE((_stats->>'rows_inserted')::int,rows_inserted),
    rows_updated=COALESCE((_stats->>'rows_updated')::int,rows_updated),
    rows_skipped=COALESCE((_stats->>'rows_skipped')::int,rows_skipped),
    rows_duplicated=COALESCE((_stats->>'rows_duplicated')::int,rows_duplicated),
    rows_failed=COALESCE((_stats->>'rows_failed')::int,rows_failed),
    resume_cursor=COALESCE((_stats->>'resume_cursor')::int,resume_cursor),
    error_summary=COALESCE(_stats->>'error_summary',error_summary),updated_at=now()
  WHERE id=_job AND organization_id=_org;
  GET DIAGNOSTICS _updated=ROW_COUNT;
  IF _updated<>1 THEN RAISE EXCEPTION 'import_job_not_found' USING ERRCODE='P0002'; END IF;
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,meta,organization_id)
  VALUES(auth.uid(),'import_'||_status,'import_job',_job::text,_stats,_org);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_release_lock(_table text, _job uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id();
BEGIN
  IF _uid IS NULL OR NOT public.can_run_import(_uid) THEN RAISE EXCEPTION 'unauthorized_import' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.import_jobs j WHERE j.id=_job AND j.organization_id=_org)
  THEN RAISE EXCEPTION 'import_job_not_found' USING ERRCODE='P0002'; END IF;
  DELETE FROM public.import_locks WHERE table_name=_table AND job_id=_job AND organization_id=_org;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_undo_job(_job uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _org text:=public.current_org_id(); _snap record; _cond text; _deleted integer:=0; _restored integer:=0;
  _d integer; _r integer;
  _allowed text[]:=ARRAY['products','categories','product_prices','ai_products_snapshot','ai_customers_snapshot',
    'ai_stock_snapshot','ai_sales_snapshot','ai_purchases_snapshot','ai_stock_movements_snapshot',
    'ai_supplier_obligations_snapshot','ai_customer_receivables_snapshot','ai_cashiers_snapshot'];
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_run_import(auth.uid()) THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.import_jobs j WHERE j.id=_job AND j.organization_id=_org)
  THEN RAISE EXCEPTION 'import_job_not_found' USING ERRCODE='P0002'; END IF;
  FOR _snap IN SELECT s.* FROM public.import_snapshots s WHERE s.job_id=_job AND s.organization_id=_org ORDER BY s.created_at DESC LOOP
    IF NOT(_snap.table_name=ANY(_allowed)) THEN RAISE EXCEPTION 'import_snapshot_table_not_allowed' USING ERRCODE='22023'; END IF;
    SELECT string_agg(format('t.%I::text IS NOT DISTINCT FROM (k.value->>%L)',c.val,c.val),' AND ')
    INTO _cond FROM jsonb_array_elements_text(_snap.payload->'key_cols') c(val);
    IF _cond IS NULL OR _cond='' THEN RAISE EXCEPTION 'import_snapshot_key_missing' USING ERRCODE='22023'; END IF;
    EXECUTE format('DELETE FROM public.%I t WHERE t.organization_id=$2 AND EXISTS(SELECT 1 FROM jsonb_array_elements($1) k WHERE %s)',_snap.table_name,_cond)
    USING _snap.payload->'keys',_org;
    GET DIAGNOSTICS _d=ROW_COUNT; _deleted:=_deleted+_d;
    EXECUTE format('INSERT INTO public.%I SELECT r.* FROM jsonb_populate_recordset(NULL::public.%I,$1) r WHERE r.organization_id=$2',_snap.table_name,_snap.table_name)
    USING _snap.payload->'existing',_org;
    GET DIAGNOSTICS _r=ROW_COUNT; _restored:=_restored+_r;
  END LOOP;
  UPDATE public.import_jobs SET status='rolled_back',updated_at=now() WHERE id=_job AND organization_id=_org;
  PERFORM public.log_audit_event('import.undo','import_jobs',_job::text,jsonb_build_object('deleted',_deleted,'restored',_restored));
  RETURN jsonb_build_object('deleted',_deleted,'restored',_restored);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.import_upsert_chunk(_table text, _rows jsonb, _on_conflict text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  _org text:=public.current_org_id(); _cols text[]; _key_cols text[]; _nonkey_cols text[]; _col text;
  _sql text; _insert_list text:=''; _update_list text:=''; _conflict_target text; _inserted int:=0; _updated int:=0;
  _cross_org_conflict boolean:=false; _join text;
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
  IF _rows IS NULL OR jsonb_typeof(_rows)<>'array' THEN RAISE EXCEPTION 'invalid_import_rows' USING ERRCODE='22023'; END IF;
  IF jsonb_array_length(_rows)=0 THEN RETURN jsonb_build_object('inserted',0,'updated',0); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(_rows)e(value) WHERE jsonb_typeof(e.value)<>'object')
  THEN RAISE EXCEPTION 'invalid_import_row' USING ERRCODE='22023'; END IF;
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
      _update_list:=_update_list||format('%I=COALESCE(EXCLUDED.%I,%I.%I),',_col,_col,_table,_col);
    END LOOP;
    _update_list:=rtrim(_update_list,',');
  END IF;
  _sql:=format($query$
    WITH src AS(SELECT * FROM jsonb_populate_recordset(NULL::public.%I,$1::jsonb)),
    ins AS(INSERT INTO public.%I(%s) SELECT %s FROM src
      ON CONFLICT(%s) DO UPDATE SET %s RETURNING(xmax=0) AS inserted)
    SELECT COALESCE(SUM(CASE WHEN inserted THEN 1 ELSE 0 END),0)::int,
           COALESCE(SUM(CASE WHEN inserted THEN 0 ELSE 1 END),0)::int FROM ins
  $query$,_table,_table,_insert_list,_insert_list,_conflict_target,
    COALESCE(NULLIF(_update_list,''),format('%I=EXCLUDED.%I',_key_cols[1],_key_cols[1])));
  EXECUTE _sql INTO _inserted,_updated;
  RETURN jsonb_build_object('inserted',_inserted,'updated',_updated);
END;
$function$
;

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
  _summary:=public.onyx_reconcile_preview(_dataset_id);

  WITH src AS (
    SELECT NULLIF(TRIM(r.sku),'') sku,SUM(COALESCE(r.quantity,0)) qty
    FROM public.onyx_dataset_rows r
    WHERE r.dataset_id=_dataset_id AND r.organization_id=_org AND r.kind IN('stock','products')
    GROUP BY 1
  ),
  cand AS (
    SELECT s.sku,s.qty,p.id product_id,p.name p_name,COALESCE(p.stock,0) p_stock
    FROM src s JOIN public.products p
      ON p.organization_id=_org AND p.deleted_at IS NULL
     AND ((p.sku IS NOT NULL AND TRIM(p.sku)=s.sku) OR (p.barcode IS NOT NULL AND TRIM(p.barcode)=s.sku))
    WHERE s.sku IS NOT NULL
  ),
  cnt AS(SELECT sku,count(*) n FROM cand GROUP BY sku)
  SELECT COALESCE(jsonb_agg(jsonb_build_object('product_id',c.product_id,'sku',c.sku,'name',c.p_name,'old',c.p_stock,'new',floor(c.qty)::int)),'[]'::jsonb)
  INTO _changes FROM cand c JOIN cnt ON cnt.sku=c.sku WHERE cnt.n=1 AND floor(c.qty)::int IS DISTINCT FROM c.p_stock;

  INSERT INTO public.stock_sync_snapshots(created_by,summary,changes,organization_id)
  VALUES(_uid,_summary,_changes,_org) RETURNING id INTO _snap;
  UPDATE public.products p SET stock=(ch->>'new')::int,updated_at=now()
  FROM jsonb_array_elements(_changes) ch WHERE p.id=(ch->>'product_id')::uuid AND p.organization_id=_org;
  GET DIAGNOSTICS _updated=ROW_COUNT;

  INSERT INTO public.onyx_reconcile_runs(dataset_id,mode,summary,snapshot_id,created_by,organization_id)
  VALUES(_dataset_id,'apply',_summary||jsonb_build_object('applied',_updated),_snap,_uid,_org) RETURNING id INTO _run;
  RETURN _summary||jsonb_build_object('applied',_updated,'snapshot_id',_snap,'run_id',_run);
END;
$function$
;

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
  WITH src AS (
    SELECT NULLIF(TRIM(r.sku),'') sku,SUM(COALESCE(r.quantity,0)) qty,MAX(COALESCE(r.price,r.cost,0)) unit_value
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
    'unchanged',count(*) FILTER(WHERE product_id IS NOT NULL AND n=1 AND floor(qty)::int=p_stock),
    'modified',count(*) FILTER(WHERE product_id IS NOT NULL AND n=1 AND floor(qty)::int IS DISTINCT FROM p_stock),
    'new_records',count(*) FILTER(WHERE product_id IS NULL),
    'ambiguous',(SELECT count(DISTINCT sku) FROM j WHERE n>1),
    'missing_in_file',(SELECT count(*) FROM public.products p WHERE p.organization_id=_org AND p.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM src s WHERE s.sku=TRIM(p.sku))),
    'qty_diff_total',COALESCE(sum(floor(qty)::int-p_stock) FILTER(WHERE product_id IS NOT NULL AND n=1),0),
    'value_diff_total',COALESCE(sum((floor(qty)::int-p_stock)*COALESCE(unit_value,0)) FILTER(WHERE product_id IS NOT NULL AND n=1),0),
    'diff_items',COALESCE((SELECT jsonb_agg(x) FROM(
      SELECT sku,p_name name,p_stock live_qty,floor(qty)::int file_qty,floor(qty)::int-p_stock diff,
        round((floor(qty)::int-p_stock)*COALESCE(unit_value,0),2) value_diff
      FROM j WHERE product_id IS NOT NULL AND n=1 AND floor(qty)::int IS DISTINCT FROM p_stock
      ORDER BY abs(floor(qty)::int-p_stock) DESC LIMIT 500)x),'[]'::jsonb),
    'errors',COALESCE((SELECT jsonb_agg(y) FROM(
      SELECT DISTINCT sku,n matches,'sku_ambiguous' error FROM j WHERE n>1 LIMIT 200)y),'[]'::jsonb)
  ) INTO _res FROM j;
  RETURN COALESCE(_res,'{}'::jsonb);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.preview_ai_stock_sync()
 RETURNS TABLE(ai_skus integer, matched integer, will_update integer, unchanged integer, unmatched integer, ambiguous integer, sample_unmatched jsonb, sample_ambiguous jsonb, sample_changes jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id();
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  RETURN QUERY
  WITH latest AS (
    SELECT DISTINCT ON (s.sku,s.warehouse) s.sku,s.warehouse,s.quantity,s.created_at
    FROM public.ai_stock_snapshot s WHERE s.organization_id=_org
    ORDER BY s.sku,s.warehouse,s.created_at DESC
  ),
  src AS (SELECT sku,sum(COALESCE(quantity,0::numeric)) total_qty FROM latest GROUP BY sku),
  candidates AS (
    SELECT s.sku ai_sku,s.total_qty,p.id product_id,p.sku p_sku,p.name p_name,p.stock p_stock
    FROM src s LEFT JOIN public.products p
      ON p.organization_id=_org AND p.deleted_at IS NULL
     AND ((p.sku IS NOT NULL AND p.sku=s.sku) OR (p.barcode IS NOT NULL AND p.barcode=s.sku))
  ),
  counts AS (SELECT ai_sku,count(product_id) match_count FROM candidates GROUP BY ai_sku),
  joined AS (SELECT c.*,cn.match_count FROM candidates c JOIN counts cn ON cn.ai_sku=c.ai_sku),
  unique_matches AS (SELECT * FROM joined WHERE product_id IS NOT NULL AND match_count=1),
  ambiguous_rows AS (SELECT ai_sku,total_qty,match_count FROM joined WHERE match_count>1 GROUP BY ai_sku,total_qty,match_count),
  unmatched_rows AS (SELECT ai_sku,total_qty FROM joined WHERE product_id IS NULL)
  SELECT
    (SELECT count(*) FROM src)::int,
    (SELECT count(*) FROM unique_matches)::int,
    (SELECT count(*) FROM unique_matches WHERE floor(COALESCE(total_qty,0))::int IS DISTINCT FROM COALESCE(p_stock,0))::int,
    (SELECT count(*) FROM unique_matches WHERE floor(COALESCE(total_qty,0))::int=COALESCE(p_stock,0))::int,
    (SELECT count(*) FROM unmatched_rows)::int,
    (SELECT count(*) FROM ambiguous_rows)::int,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('sku',ai_sku,'qty',total_qty)) FROM (SELECT * FROM unmatched_rows LIMIT 100) u),'[]'::jsonb),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('sku',ai_sku,'qty',total_qty,'products',match_count)) FROM (SELECT * FROM ambiguous_rows LIMIT 100) a),'[]'::jsonb),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('sku',p_sku,'name',p_name,'old',p_stock,'new',floor(COALESCE(total_qty,0))::int))
      FROM (SELECT * FROM unique_matches WHERE floor(COALESCE(total_qty,0))::int IS DISTINCT FROM COALESCE(p_stock,0) LIMIT 100) c),'[]'::jsonb);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.reindex_search(_batch integer DEFAULT 500)
 RETURNS TABLE(reindexed integer, remaining bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _v int; _n int; _c int;
BEGIN
  IF _uid IS NULL OR NOT public.is_staff(_uid) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE='42501'; END IF;
  SELECT search_index_version,normalization_version INTO _v,_n FROM public.search_index_meta WHERE id=1;
  WITH todo AS(
    SELECT id FROM public.products WHERE organization_id=_org
      AND(search_index_version<>_v OR normalization_version<>_n OR search_norm IS NULL)
    LIMIT GREATEST(1,LEAST(_batch,5000))
  )
  UPDATE public.products p SET updated_at=p.updated_at FROM todo t
  WHERE p.id=t.id AND p.organization_id=_org;
  GET DIAGNOSTICS _c=ROW_COUNT;
  UPDATE public.search_index_meta SET last_reindex_at=now() WHERE id=1;
  reindexed:=_c;
  SELECT count(*) INTO remaining FROM public.products WHERE organization_id=_org
    AND(search_index_version<>_v OR normalization_version<>_n OR search_norm IS NULL);
  RETURN NEXT;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.restore_system_point(_id uuid)
 RETURNS TABLE(restored_rows integer, safety_point uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _payload jsonb; _label text;
  _t text; _rows jsonb; _cols text; _updates text; _n integer; _total integer:=0; _safety uuid;
  _tables text[]:=ARRAY['categories','products','product_prices','pricing_rules','offer_items','admin_settings'];
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized_restore' USING ERRCODE='42501'; END IF;
  SELECT payload,label INTO _payload,_label FROM public.system_restore_points WHERE id=_id AND organization_id=_org;
  IF _payload IS NULL THEN RAISE EXCEPTION 'restore_point_not_found' USING ERRCODE='P0002'; END IF;
  IF NOT public.is_system_admin(_uid) AND _payload ? 'admin_settings'
     AND COALESCE(jsonb_array_length(_payload->'admin_settings'),0)>0
  THEN RAISE EXCEPTION 'global_settings_restore_requires_system_admin' USING ERRCODE='42501'; END IF;
  _safety:=public.create_restore_point('نقطة أمان قبل الاستعادة: '||_label,NULL,'auto');
  FOREACH _t IN ARRAY _tables LOOP
    _rows:=COALESCE(_payload->_t,'[]'::jsonb);
    IF _t='admin_settings' THEN CONTINUE WHEN NOT public.is_system_admin(_uid);
    ELSE
      SELECT COALESCE(jsonb_agg(e.value),'[]'::jsonb) INTO _rows
      FROM jsonb_array_elements(_rows) e(value) WHERE e.value->>'organization_id'=_org;
    END IF;
    CONTINUE WHEN jsonb_typeof(_rows)<>'array' OR jsonb_array_length(_rows)=0;
    SELECT string_agg(format('%I',c.column_name),', ' ORDER BY c.ordinal_position),
           string_agg(format('%I=EXCLUDED.%I',c.column_name,c.column_name),', ' ORDER BY c.ordinal_position)
    INTO _cols,_updates FROM information_schema.columns c
    WHERE c.table_schema='public' AND c.table_name=_t
      AND c.column_name IN(SELECT jsonb_object_keys(_rows->0));
    IF _cols IS NULL OR _updates IS NULL THEN RAISE EXCEPTION 'restore_payload_has_no_compatible_columns_for_%',_t; END IF;
    EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM jsonb_populate_recordset(NULL::public.%I,$1) ON CONFLICT(id) DO UPDATE SET %s',
      _t,_cols,_cols,_t,_updates) USING _rows;
    GET DIAGNOSTICS _n=ROW_COUNT; _total:=_total+_n;
  END LOOP;
  UPDATE public.system_restore_points SET restored_at=now(),restored_by=_uid WHERE id=_id AND organization_id=_org;
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,meta,organization_id)
  VALUES(_uid,'system.restore','system_restore_points',_id::text,jsonb_build_object('label',_label,'rows',_total,'safety_point',_safety),_org);
  restored_rows:=_total; safety_point:=_safety; RETURN NEXT;
END;
$function$
;

CREATE OR REPLACE FUNCTION public.restore_user(_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _actor uuid:=auth.uid(); _org text:=public.current_org_id(); _changed integer;
BEGIN
  IF _actor IS NULL OR NOT public.is_admin_any(_actor) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  UPDATE public.profiles SET is_active=true,archived_at=NULL
  WHERE id=_user_id AND organization_id=_org AND archived_at IS NOT NULL;
  GET DIAGNOSTICS _changed=ROW_COUNT;
  IF _changed<>1 THEN RAISE EXCEPTION 'target_user_not_found_or_not_archived' USING ERRCODE='P0002'; END IF;
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,organization_id)
  VALUES(_actor,'restore_user','profile',_user_id::text,_org);
END;
$function$
;

CREATE OR REPLACE FUNCTION public.rollback_ai_stock_sync(_snapshot_id uuid)
 RETURNS TABLE(restored integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE _uid uuid:=auth.uid(); _org text:=public.current_org_id(); _changes jsonb; _already timestamptz; _restored int:=0;
BEGIN
  IF _uid IS NULL OR NOT public.is_admin_any(_uid) THEN RAISE EXCEPTION 'unauthorized' USING ERRCODE='42501'; END IF;
  SELECT changes,rolled_back_at INTO _changes,_already FROM public.stock_sync_snapshots
  WHERE id=_snapshot_id AND organization_id=_org FOR UPDATE;
  IF NOT FOUND OR _changes IS NULL THEN RAISE EXCEPTION 'snapshot_not_found' USING ERRCODE='P0002'; END IF;
  IF _already IS NOT NULL THEN RAISE EXCEPTION 'snapshot_already_rolled_back' USING ERRCODE='23514'; END IF;
  UPDATE public.products p SET stock=(c->>'old')::int,updated_at=now()
  FROM jsonb_array_elements(_changes) c
  WHERE p.id=(c->>'product_id')::uuid AND p.organization_id=_org;
  GET DIAGNOSTICS _restored=ROW_COUNT;
  UPDATE public.stock_sync_snapshots SET rolled_back_at=now(),rolled_back_by=_uid
  WHERE id=_snapshot_id AND organization_id=_org;
  INSERT INTO public.audit_logs(actor_id,action,entity,entity_id,meta,organization_id)
  VALUES(_uid,'ai_stock_sync_rollback','stock_sync_snapshot',_snapshot_id::text,jsonb_build_object('restored',_restored),_org);
  restored:=_restored; RETURN NEXT;
END;
$function$
;

COMMIT;
