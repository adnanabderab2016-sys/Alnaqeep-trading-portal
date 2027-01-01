CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;

CREATE SCHEMA auth;
CREATE FUNCTION auth.uid()
RETURNS uuid LANGUAGE sql STABLE
AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role()
RETURNS text LANGUAGE sql STABLE
AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;

CREATE FUNCTION public.current_org_id()
RETURNS text LANGUAGE sql STABLE
AS $$ SELECT COALESCE(NULLIF(current_setting('app.test_org', true), ''), 'default') $$;

CREATE FUNCTION public.can_run_import(_uid uuid)
RETURNS boolean LANGUAGE sql STABLE
AS $$ SELECT _uid IN (
  '11111111-1111-4111-8111-111111111111'::uuid,
  '22222222-2222-4222-8222-222222222222'::uuid
) $$;

CREATE TYPE public.customer_tier AS ENUM ('wholesale_wholesale', 'wholesale', 'retail');

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  tier public.customer_tier NOT NULL,
  is_approved boolean NOT NULL DEFAULT false,
  organization_id text NOT NULL DEFAULT 'default'
);

CREATE TABLE public.import_jobs (
  id uuid PRIMARY KEY,
  organization_id text NOT NULL,
  table_name text NOT NULL,
  status text NOT NULL,
  mode text NOT NULL DEFAULT 'apply',
  source text NOT NULL DEFAULT 'test',
  strict boolean NOT NULL DEFAULT false,
  rows_read integer NOT NULL DEFAULT 0,
  rows_inserted integer NOT NULL DEFAULT 0,
  rows_updated integer NOT NULL DEFAULT 0,
  rows_failed integer NOT NULL DEFAULT 0,
  rows_skipped integer NOT NULL DEFAULT 0,
  rows_duplicated integer NOT NULL DEFAULT 0,
  resume_cursor integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  cancelled_at timestamptz,
  duration_ms integer,
  error_summary text,
  file_name text,
  file_hash text,
  file_size bigint,
  chunk_size integer,
  user_id uuid,
  delete_missing boolean NOT NULL DEFAULT false
);

CREATE TABLE public.import_locks (
  organization_id text NOT NULL,
  table_name text NOT NULL,
  job_id uuid NOT NULL REFERENCES public.import_jobs(id),
  locked_by uuid NOT NULL,
  locked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, table_name)
);

CREATE TABLE public.audit_logs (
  id bigserial PRIMARY KEY,
  actor_id uuid NOT NULL,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  organization_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.import_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.import_jobs(id),
  table_name text NOT NULL,
  rows_backed_up integer NOT NULL DEFAULT 0,
  payload jsonb NOT NULL,
  organization_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  organization_id text NOT NULL,
  stock integer NOT NULL DEFAULT 0,
  stock_baseline integer NOT NULL DEFAULT 0,
  unit text,
  barcode text,
  is_active boolean NOT NULL DEFAULT true,
  stock_known boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  is_customer_visible boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION public.maintain_stock_baseline()
RETURNS trigger LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stock_baseline IS DISTINCT FROM OLD.stock_baseline THEN
    RETURN NEW;
  END IF;
  NEW.stock_baseline := GREATEST(COALESCE(NEW.stock_baseline, 0), COALESCE(NEW.stock, 0));
  RETURN NEW;
END;
$function$;

CREATE TRIGGER products_stock_baseline
BEFORE INSERT OR UPDATE OF stock, stock_baseline ON public.products
FOR EACH ROW EXECUTE FUNCTION public.maintain_stock_baseline();

CREATE TABLE public.categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  image_url text,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  parent_id uuid,
  organization_id text NOT NULL DEFAULT 'default',
  CONSTRAINT categories_parent_id_fkey
    FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE SET NULL
);

-- Match the connected database's global name identity index exactly.
CREATE UNIQUE INDEX categories_name_key ON public.categories(name);

CREATE TABLE public.product_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sku text UNIQUE,
  name text,
  organization_id text NOT NULL,
  price numeric,
  product_id uuid REFERENCES public.products(id),
  tier public.customer_tier
);

CREATE UNIQUE INDEX product_prices_org_product_tier_uidx
  ON public.product_prices (organization_id, product_id, tier);

ALTER TABLE public.product_prices
  ALTER COLUMN product_id SET NOT NULL,
  ALTER COLUMN tier SET NOT NULL,
  ALTER COLUMN price SET DEFAULT 0,
  ALTER COLUMN price SET NOT NULL;
ALTER TABLE public.product_prices
  ADD COLUMN is_locked boolean NOT NULL DEFAULT false,
  ADD COLUMN locked_by uuid,
  ADD COLUMN locked_at timestamptz;
CREATE UNIQUE INDEX product_prices_product_tier_fixture_uidx
  ON public.product_prices(product_id, tier);

CREATE TABLE public.pricing_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id text NOT NULL DEFAULT 'default'
);

CREATE TABLE public.price_change_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  tier public.customer_tier NOT NULL,
  old_price numeric,
  new_price numeric NOT NULL,
  source text NOT NULL DEFAULT 'manual',
  rule_id uuid REFERENCES public.pricing_rules(id) ON DELETE SET NULL,
  batch_id uuid,
  reason text,
  changed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  organization_id text NOT NULL DEFAULT public.current_org_id()
);

CREATE TABLE public.pricing_test_outbox (
  id bigserial PRIMARY KEY,
  product_id uuid NOT NULL,
  batch_id uuid,
  event_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.test_pricing_outbox_trigger()
RETURNS trigger LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.product_id::text = NULLIF(
    current_setting('app.test_outbox_failure_product', true),
    ''
  ) THEN
    RAISE EXCEPTION 'test_price_outbox_failure';
  END IF;

  INSERT INTO public.pricing_test_outbox(product_id, batch_id, event_key)
  VALUES (NEW.product_id, NEW.batch_id, 'price.changed:' || NEW.id::text);
  RETURN NEW;
END;
$function$;

CREATE TRIGGER test_pricing_outbox
AFTER INSERT ON public.price_change_log
FOR EACH ROW EXECUTE FUNCTION public.test_pricing_outbox_trigger();

CREATE OR REPLACE FUNCTION public.test_product_price_audit()
RETURNS trigger LANGUAGE plpgsql
AS $function$
BEGIN
  INSERT INTO public.audit_logs(
    actor_id, action, entity, entity_id, meta, organization_id
  )
  VALUES (
    auth.uid(),
    'product_price_' || lower(TG_OP),
    'product_prices',
    NEW.id::text,
    jsonb_build_object('product_id', NEW.product_id, 'tier', NEW.tier, 'price', NEW.price),
    NEW.organization_id
  );
  RETURN NEW;
END;
$function$;

CREATE TRIGGER test_product_price_audit
AFTER INSERT OR UPDATE ON public.product_prices
FOR EACH ROW EXECUTE FUNCTION public.test_product_price_audit();

CREATE OR REPLACE FUNCTION public.can_edit_prices(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE
AS $function$
  SELECT _user_id = '11111111-1111-4111-8111-111111111111'::uuid
$function$;

CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_code text NOT NULL DEFAULT gen_random_uuid()::text,
  user_id uuid NOT NULL,
  organization_id text NOT NULL DEFAULT public.current_org_id(),
  tier public.customer_tier NOT NULL,
  total numeric(14,2) NOT NULL DEFAULT 0,
  notes text,
  status text NOT NULL,
  price_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id),
  product_id uuid NOT NULL REFERENCES public.products(id),
  product_name text NOT NULL,
  product_name_snapshot text NOT NULL,
  item_code text,
  unit_snapshot text NOT NULL,
  quantity integer NOT NULL,
  unit_price numeric(12,2) NOT NULL,
  subtotal numeric(14,2) NOT NULL,
  discount_snapshot numeric(14,2) NOT NULL DEFAULT 0,
  tax_snapshot numeric(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE public.order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id),
  status text NOT NULL,
  note text,
  changed_by uuid
);

CREATE FUNCTION public.rebuild_invoice_snapshot(_order_id uuid)
RETURNS void LANGUAGE plpgsql
AS $$
BEGIN
  RETURN;
END;
$$;

CREATE TABLE public.ai_stock_snapshot (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL,
  sku text NOT NULL,
  warehouse text NOT NULL DEFAULT '',
  quantity numeric DEFAULT 0,
  snapshot_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  organization_id text NOT NULL DEFAULT 'default',
  UNIQUE (sku, warehouse)
);

CREATE TABLE public.test_import_trigger_control (
  id integer PRIMARY KEY,
  sleep_seconds numeric NOT NULL
);
INSERT INTO public.test_import_trigger_control(id, sleep_seconds) VALUES (1, 2);

CREATE FUNCTION public.test_delay_product_insert()
RETURNS trigger LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_sleep(
    (SELECT sleep_seconds::double precision
     FROM public.test_import_trigger_control WHERE id = 1)
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER test_delay_product_insert
BEFORE INSERT ON public.products
FOR EACH ROW EXECUTE FUNCTION public.test_delay_product_insert();

\i supabase/migrations/20261230011100_fix_import_upsert_parameter_binding.sql
\i supabase/migrations/20261230011500_cancel_stale_empty_import_jobs.sql
\i supabase/migrations/20261230011600_serialize_import_chunk_with_cancel.sql
\i supabase/migrations/20261230011700_preserve_unknown_onyx_stock.sql
\i supabase/migrations/20261230011800_add_sku_category_identity.sql
-- Re-applying this additive migration must remain safe and idempotent.
\i supabase/migrations/20261230011800_add_sku_category_identity.sql
\i supabase/migrations/20261230011900_use_base_price_fallback_for_customer_orders.sql
\i supabase/migrations/20261230012000_scope_category_name_uniqueness.sql
\i supabase/migrations/20261231020000_mark_product_stock_known_from_explicit_import.sql
\i supabase/migrations/20261231030000_apply_pricing_batch_atomically.sql
\i supabase/migrations/20261231040000_import_prices_atomically_and_enforce_price_permissions.sql
\i supabase/migrations/20270101020000_expand_atomic_pricing_batch_to_2000_rows.sql
\i supabase/migrations/20270101040000_preserve_fractional_product_stock.sql
\i supabase/migrations/20270101041000_preserve_fractional_stock_sync.sql
-- Re-applying the tenant-scoped name migration must also remain safe.
\i supabase/migrations/20261230012000_scope_category_name_uniqueness.sql

INSERT INTO public.import_jobs(
  id, organization_id, table_name, status, mode, rows_read, updated_at, started_at
) VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'default', 'products', 'running', 'apply', 1,
  now() - interval '2 hours', now() - interval '2 hours'
);

INSERT INTO public.import_locks(organization_id, table_name, job_id, locked_by)
VALUES (
  'default', 'products',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  '11111111-1111-4111-8111-111111111111'
);
