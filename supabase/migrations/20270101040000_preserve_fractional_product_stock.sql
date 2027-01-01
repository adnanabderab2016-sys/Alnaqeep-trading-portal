-- Product quantities may include partial cases and fractional unit conversions.
-- Preserve three decimal places instead of silently rounding values in the import normalizer.
BEGIN;

-- PostgreSQL will not change the type of a trigger-dependent column while
-- the trigger exists. Drop/recreate it within this same transaction so there
-- is no committed state without baseline maintenance.
DROP TRIGGER IF EXISTS products_stock_baseline ON public.products;

ALTER TABLE public.products
  ALTER COLUMN stock TYPE numeric(14,3) USING stock::numeric(14,3),
  ALTER COLUMN stock_baseline TYPE numeric(14,3) USING stock_baseline::numeric(14,3);

COMMENT ON COLUMN public.products.stock IS
  'On-hand quantity; supports fractional units to three decimal places.';
COMMENT ON COLUMN public.products.stock_baseline IS
  'Verified stock baseline; supports fractional units to three decimal places.';

CREATE TRIGGER products_stock_baseline
BEFORE INSERT OR UPDATE OF stock, stock_baseline ON public.products
FOR EACH ROW EXECUTE FUNCTION public.maintain_stock_baseline();

COMMIT;
