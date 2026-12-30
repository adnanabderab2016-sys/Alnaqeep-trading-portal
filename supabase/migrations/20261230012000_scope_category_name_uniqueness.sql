-- Category display names are unique within an organization, not globally.
-- The import RPC injects organization_id from the authenticated DB context.
BEGIN;

-- Establish the tenant-scoped uniqueness before removing the legacy global key.
CREATE UNIQUE INDEX IF NOT EXISTS categories_organization_name_uidx
  ON public.categories (organization_id, name);

-- Some installations may have created categories_name_key as a constraint,
-- while the connected deployment has it as a standalone unique index.
DO $migration$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.categories'::regclass
      AND conname = 'categories_name_key'
      AND contype = 'u'
  ) THEN
    ALTER TABLE public.categories
      DROP CONSTRAINT categories_name_key;
  END IF;
END
$migration$;

DROP INDEX IF EXISTS public.categories_name_key;

COMMENT ON INDEX public.categories_organization_name_uidx IS
  'Category display names are unique per organization; equal names may exist in different organizations.';

COMMIT;
