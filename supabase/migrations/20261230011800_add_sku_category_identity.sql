-- Stable, organization-scoped identity for categories inferred from product SKU paths.
-- NULL keys remain valid for existing manually managed categories.
BEGIN;

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS sku_prefix text,
  ADD COLUMN IF NOT EXISTS sku_category_key text;

CREATE UNIQUE INDEX IF NOT EXISTS categories_organization_sku_category_key_uidx
  ON public.categories (organization_id, sku_category_key);

COMMENT ON COLUMN public.categories.sku_prefix IS
  'Numeric SKU prefix used to infer a product category or subcategory.';
COMMENT ON COLUMN public.categories.sku_category_key IS
  'Stable idempotency key for an inferred category path within one organization.';

COMMIT;
