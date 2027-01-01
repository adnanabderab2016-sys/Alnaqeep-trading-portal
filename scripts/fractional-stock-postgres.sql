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
