-- Product quantities may include partial cases and fractional unit conversions.
-- Preserve three decimal places instead of silently rounding values in the import normalizer.
BEGIN;

ALTER TABLE public.products
  ALTER COLUMN stock TYPE numeric(14,3) USING stock::numeric(14,3),
  ALTER COLUMN stock_baseline TYPE numeric(14,3) USING stock_baseline::numeric(14,3);

COMMENT ON COLUMN public.products.stock IS
  'On-hand quantity; supports fractional units to three decimal places.';
COMMENT ON COLUMN public.products.stock_baseline IS
  'Verified stock baseline; supports fractional units to three decimal places.';

COMMIT;
