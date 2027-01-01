-- A missing Onyx stock balance must remain NULL, never inherit a synthetic zero.
BEGIN;

ALTER TABLE public.ai_stock_snapshot
  ALTER COLUMN quantity DROP DEFAULT;

COMMENT ON COLUMN public.ai_stock_snapshot.quantity IS
  'Explicit Onyx stock quantity. NULL means unknown; it must never be defaulted to zero.';

COMMIT;
