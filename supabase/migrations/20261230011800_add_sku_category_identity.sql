-- Stable, organization-scoped identity for categories inferred from product SKU paths.
-- NULL keys remain valid for existing manually managed categories.
-- A child category must never reference a parent owned by another organization.
BEGIN;

ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS sku_prefix text,
  ADD COLUMN IF NOT EXISTS sku_category_key text;

CREATE UNIQUE INDEX IF NOT EXISTS categories_organization_sku_category_key_uidx
  ON public.categories (organization_id, sku_category_key);

-- PostgreSQL requires a unique referenced key for the composite tenant-aware
-- foreign key. The primary key on id remains the application-facing identity.
CREATE UNIQUE INDEX IF NOT EXISTS categories_organization_id_id_uidx
  ON public.categories (organization_id, id);

-- Replace the legacy id-only self-reference with a tenant-scoped relationship.
-- Preserve the old behavior of unparenting children when a parent is deleted,
-- while leaving organization_id untouched.
ALTER TABLE public.categories
  DROP CONSTRAINT IF EXISTS categories_parent_id_fkey;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.categories'::regclass
      AND conname = 'categories_parent_same_organization_fkey'
  ) THEN
    ALTER TABLE public.categories
      ADD CONSTRAINT categories_parent_same_organization_fkey
      FOREIGN KEY (organization_id, parent_id)
      REFERENCES public.categories (organization_id, id)
      ON DELETE SET NULL (parent_id)
      NOT VALID;
  END IF;
END
$migration$;

ALTER TABLE public.categories
  VALIDATE CONSTRAINT categories_parent_same_organization_fkey;

COMMENT ON COLUMN public.categories.sku_prefix IS
  'Numeric SKU prefix used to infer a product category or subcategory.';
COMMENT ON COLUMN public.categories.sku_category_key IS
  'Stable idempotency key for an inferred category path within one organization.';

COMMIT;
