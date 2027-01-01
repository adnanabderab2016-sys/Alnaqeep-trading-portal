-- Expand the atomic price batch limit so a full catalogue price sheet
-- (up to 537 products × three customer tiers) commits in one transaction.
BEGIN;

ALTER TABLE public.pricing_apply_batches
  DROP CONSTRAINT IF EXISTS pricing_apply_batches_row_count_check;

ALTER TABLE public.pricing_apply_batches
  ADD CONSTRAINT pricing_apply_batches_row_count_check
  CHECK (row_count > 0 AND row_count <= 2000);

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
     OR jsonb_array_length(_rows) > 2000 THEN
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
    RAISE EXCEPTION 'apply_pricing_batch_missing_after_batch_limit_migration';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.pricing_apply_batches'::regclass
      AND conname = 'pricing_apply_batches_row_count_check'
  ) THEN
    RAISE EXCEPTION 'pricing_apply_batches_limit_constraint_missing';
  END IF;
END;
$assert$;

COMMIT;
NOTIFY pgrst, 'reload schema';
