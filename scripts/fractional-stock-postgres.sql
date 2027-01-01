\set ON_ERROR_STOP on

-- Runtime regression: numeric stock keeps the workbook's fractional quantities.
INSERT INTO public.products(
  sku, name, organization_id, stock, stock_baseline, unit,
  is_active, stock_known, is_customer_visible
) VALUES (
  'FRACTIONAL-STOCK-REGRESSION',
  'Fractional stock test fixture',
  'default',
  0.025,
  0,
  'unit',
  false,
  true,
  false
);

DO $fractional_stock_test$
DECLARE
  _stock numeric;
  _baseline numeric;
BEGIN
  SELECT stock, stock_baseline
    INTO _stock, _baseline
  FROM public.products
  WHERE sku = 'FRACTIONAL-STOCK-REGRESSION';

  IF _stock IS DISTINCT FROM 0.025::numeric
     OR _baseline IS DISTINCT FROM 0.025::numeric THEN
    RAISE EXCEPTION 'fractional_insert_was_rounded: stock=%, baseline=%', _stock, _baseline;
  END IF;

  UPDATE public.products
  SET stock = 20.75
  WHERE sku = 'FRACTIONAL-STOCK-REGRESSION';

  SELECT stock, stock_baseline
    INTO _stock, _baseline
  FROM public.products
  WHERE sku = 'FRACTIONAL-STOCK-REGRESSION';

  IF _stock IS DISTINCT FROM 20.75::numeric
     OR _baseline IS DISTINCT FROM 20.75::numeric THEN
    RAISE EXCEPTION 'fractional_update_was_rounded: stock=%, baseline=%', _stock, _baseline;
  END IF;

  UPDATE public.products
  SET stock = 0.025
  WHERE sku = 'FRACTIONAL-STOCK-REGRESSION';

  SELECT stock, stock_baseline
    INTO _stock, _baseline
  FROM public.products
  WHERE sku = 'FRACTIONAL-STOCK-REGRESSION';

  IF _stock IS DISTINCT FROM 0.025::numeric
     OR _baseline IS DISTINCT FROM 20.75::numeric THEN
    RAISE EXCEPTION 'fractional_baseline_trigger_regressed: stock=%, baseline=%', _stock, _baseline;
  END IF;
END;
$fractional_stock_test$;

SELECT 'PASS: fractional stock 0.025 / 20.75 persists exactly and baseline remains monotonic'
  AS verification;


-- Onyx reconciliation must reject missing stock rather than treating NULL as zero.
CREATE TABLE public.onyx_datasets (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL
);

CREATE TABLE public.onyx_dataset_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id uuid NOT NULL,
  organization_id text NOT NULL,
  kind text NOT NULL,
  sku text,
  name text,
  warehouse text,
  quantity numeric,
  price numeric,
  cost numeric
);

CREATE TABLE public.stock_sync_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL,
  summary jsonb NOT NULL,
  changes jsonb NOT NULL,
  organization_id text NOT NULL,
  rolled_back_at timestamptz,
  rolled_back_by uuid
);

CREATE TABLE public.onyx_reconcile_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id uuid NOT NULL,
  mode text NOT NULL,
  summary jsonb NOT NULL,
  snapshot_id uuid,
  created_by uuid NOT NULL,
  organization_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.is_admin_any(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
AS $function$
  SELECT _uid = '11111111-1111-4111-8111-111111111111'::uuid
$function$;

INSERT INTO public.products(
  sku, name, organization_id, stock, stock_baseline, unit,
  is_active, stock_known, is_customer_visible
) VALUES (
  'ONYX-FRACTIONAL-REGRESSION',
  'Onyx fractional stock test fixture',
  'default',
  0.025,
  0.025,
  'unit',
  true,
  false,
  false
);

INSERT INTO public.onyx_datasets(id, organization_id)
VALUES ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'default');

INSERT INTO public.onyx_dataset_rows(
  dataset_id, organization_id, kind, sku, warehouse, quantity
) VALUES
(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'default',
  'stock',
  'ONYX-FRACTIONAL-REGRESSION',
  'warehouse-a',
  1.25
),
(
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'default',
  'stock',
  'ONYX-FRACTIONAL-REGRESSION',
  'warehouse-b',
  NULL
);

SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
SELECT set_config('request.jwt.claim.role', 'authenticated', false);
SELECT set_config('app.test_org', 'default', false);

DO $onyx_unknown_quantity_test$
DECLARE
  _dataset uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  _preview jsonb;
  _applied jsonb;
  _snapshot uuid;
  _stock numeric;
  _known boolean;
  _restored integer;
BEGIN
  BEGIN
    PERFORM public.onyx_reconcile_preview(_dataset);
    RAISE EXCEPTION 'expected_onyx_preview_to_reject_missing_quantity';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN
      IF SQLERRM <> 'onyx_stock_quantity_missing' THEN
        RAISE;
      END IF;
  END;

  BEGIN
    PERFORM public.onyx_reconcile_apply(_dataset);
    RAISE EXCEPTION 'expected_onyx_apply_to_reject_missing_quantity';
  EXCEPTION
    WHEN SQLSTATE '22023' THEN
      IF SQLERRM <> 'onyx_stock_quantity_missing' THEN
        RAISE;
      END IF;
  END;

  SELECT stock, stock_known
    INTO _stock, _known
  FROM public.products
  WHERE sku = 'ONYX-FRACTIONAL-REGRESSION';

  IF _stock IS DISTINCT FROM 0.025::numeric OR _known IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'missing_onyx_quantity_changed_live_stock: stock=%, known=%', _stock, _known;
  END IF;

  IF EXISTS (SELECT 1 FROM public.stock_sync_snapshots) THEN
    RAISE EXCEPTION 'missing_onyx_quantity_created_a_snapshot';
  END IF;

  UPDATE public.onyx_dataset_rows
  SET quantity = 0.50
  WHERE dataset_id = _dataset
    AND warehouse = 'warehouse-b';

  _preview := public.onyx_reconcile_preview(_dataset);
  IF (_preview->>'matched')::integer <> 1
     OR (_preview->>'modified')::integer <> 1
     OR (_preview->'diff_items'->0->>'file_qty')::numeric <> 1.75::numeric THEN
    RAISE EXCEPTION 'fractional_onyx_preview_mismatch: %', _preview;
  END IF;

  _applied := public.onyx_reconcile_apply(_dataset);
  _snapshot := (_applied->>'snapshot_id')::uuid;

  SELECT stock, stock_known
    INTO _stock, _known
  FROM public.products
  WHERE sku = 'ONYX-FRACTIONAL-REGRESSION';

  IF _stock IS DISTINCT FROM 1.75::numeric OR _known IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'onyx_apply_did_not_mark_verified_fractional_stock: stock=%, known=%', _stock, _known;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.stock_sync_snapshots s
    CROSS JOIN LATERAL jsonb_array_elements(s.changes) change
    WHERE s.id = _snapshot
      AND change->>'old_stock_known' = 'false'
  ) THEN
    RAISE EXCEPTION 'onyx_snapshot_did_not_preserve_previous_stock_known';
  END IF;

  SELECT restored
    INTO _restored
  FROM public.rollback_ai_stock_sync(_snapshot);

  SELECT stock, stock_known
    INTO _stock, _known
  FROM public.products
  WHERE sku = 'ONYX-FRACTIONAL-REGRESSION';

  IF _restored <> 1 OR _stock IS DISTINCT FROM 0.025::numeric OR _known IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'onyx_snapshot_rollback_did_not_restore_stock_and_knowledge: restored=%, stock=%, known=%',
      _restored, _stock, _known;
  END IF;
END;
$onyx_unknown_quantity_test$;

DELETE FROM public.onyx_reconcile_runs;
DELETE FROM public.stock_sync_snapshots;
DELETE FROM public.onyx_dataset_rows;
DELETE FROM public.onyx_datasets;
DELETE FROM public.products WHERE sku = 'ONYX-FRACTIONAL-REGRESSION';

SELECT 'PASS: Onyx rejects unknown stock, preserves 3-decimal quantities, marks verified stock known, and rollback restores the prior marker'
  AS verification;
