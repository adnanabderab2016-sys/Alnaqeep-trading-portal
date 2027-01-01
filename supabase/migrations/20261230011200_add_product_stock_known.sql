BEGIN;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS stock_known boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.products.stock_known IS
  'True only when an on-hand quantity has been explicitly verified or imported from a trusted stock source. False means unknown, not zero.';

COMMIT;