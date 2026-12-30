-- Disposable PostgreSQL 17 proof for create_order's base-price fallback.
-- Runs after import-rpc-postgres-fixture.sql; no live data is touched.

CREATE TYPE public.customer_tier AS ENUM ('wholesale_wholesale', 'wholesale', 'retail');

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY,
  tier public.customer_tier NOT NULL,
  is_approved boolean NOT NULL DEFAULT true
);

ALTER TABLE public.products
  ADD COLUMN unit text DEFAULT 'قطعة',
  ADD COLUMN barcode text,
  ADD COLUMN is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN is_customer_visible boolean NOT NULL DEFAULT true,
  ADD COLUMN stock_known boolean NOT NULL DEFAULT true,
  ADD COLUMN deleted_at timestamptz;

ALTER TABLE public.product_prices
  ADD COLUMN product_id uuid,
  ADD COLUMN tier public.customer_tier;

CREATE UNIQUE INDEX product_prices_product_tier_org_uidx
  ON public.product_prices(product_id, tier, organization_id);

CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  tier public.customer_tier NOT NULL,
  total numeric(14,2) NOT NULL DEFAULT 0,
  notes text,
  status text NOT NULL,
  order_code text NOT NULL DEFAULT ('ORD-' || substr(gen_random_uuid()::text, 1, 8)),
  organization_id text NOT NULL DEFAULT public.current_org_id(),
  price_snapshot jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES public.orders(id),
  product_id uuid NOT NULL,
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
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.orders(id),
  status text NOT NULL,
  note text NOT NULL,
  changed_by uuid
);

CREATE OR REPLACE FUNCTION public.rebuild_invoice_snapshot(_order_id uuid)
RETURNS void
LANGUAGE plpgsql
AS $function$
BEGIN
  RETURN;
END;
$function$;

-- Disable only the race-test delay trigger for these commerce fixtures.
ALTER TABLE public.products DISABLE TRIGGER test_delay_product_insert;

INSERT INTO public.products(
  id, sku, name, organization_id, stock, unit, is_active,
  is_customer_visible, stock_known
) VALUES
  ('30000000-0000-4000-8000-000000000001', 'BASE-RETAIL', 'صنف أساس للتجزئة', 'org-a', 30, 'كيس', true, true, true),
  ('30000000-0000-4000-8000-000000000002', 'BASE-WHOLESALE', 'صنف أساس للجملة', 'org-a', 30, 'كيس', true, true, true),
  ('30000000-0000-4000-8000-000000000003', 'OVERRIDE-WHOLESALE', 'صنف بسعر جملة مستقل', 'org-a', 30, 'كيس', true, true, true),
  ('30000000-0000-4000-8000-000000000004', 'FOREIGN-BASE', 'صنف بمؤسسة أخرى', 'org-a', 30, 'كيس', true, true, true),
  ('30000000-0000-4000-8000-000000000005', 'ZERO-OVERRIDE', 'صنف بسعر فئة غير صالح', 'org-a', 30, 'كيس', true, true, true);

INSERT INTO public.product_prices(sku, name, organization_id, product_id, tier, price)
VALUES
  ('BASE-RETAIL-BASE', 'صنف أساس للتجزئة', 'org-a', '30000000-0000-4000-8000-000000000001', 'wholesale_wholesale', 11400),
  ('BASE-WHOLESALE-BASE', 'صنف أساس للجملة', 'org-a', '30000000-0000-4000-8000-000000000002', 'wholesale_wholesale', 11400),
  ('OVERRIDE-BASE', 'صنف بسعر جملة مستقل', 'org-a', '30000000-0000-4000-8000-000000000003', 'wholesale_wholesale', 11400),
  ('OVERRIDE-TIER', 'صنف بسعر جملة مستقل', 'org-a', '30000000-0000-4000-8000-000000000003', 'wholesale', 12540),
  ('FOREIGN-ONLY-BASE', 'صنف بمؤسسة أخرى', 'org-b', '30000000-0000-4000-8000-000000000004', 'wholesale_wholesale', 11400),
  ('ZERO-BASE', 'صنف بسعر فئة غير صالح', 'org-a', '30000000-0000-4000-8000-000000000005', 'wholesale_wholesale', 11400),
  ('ZERO-TIER', 'صنف بسعر فئة غير صالح', 'org-a', '30000000-0000-4000-8000-000000000005', 'retail', 0);

INSERT INTO public.profiles(id, tier, is_approved)
VALUES
  ('40000000-0000-4000-8000-000000000001', 'retail', true),
  ('40000000-0000-4000-8000-000000000002', 'wholesale', true),
  ('40000000-0000-4000-8000-000000000003', 'wholesale', true),
  ('40000000-0000-4000-8000-000000000004', 'retail', true),
  ('40000000-0000-4000-8000-000000000005', 'retail', true);

\i supabase/migrations/20261230011900_use_base_price_fallback_for_customer_orders.sql

SET app.test_org = 'org-a';

DO $test$
DECLARE
  _created record;
  _price numeric(12,2);
  _snapshot jsonb;
  _rejected boolean;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000001', true);
  SELECT * INTO _created
  FROM public.create_order(
    '[{"product_id":"30000000-0000-4000-8000-000000000001","quantity":2}]'::jsonb,
    'base fallback retail'
  );
  SELECT oi.unit_price INTO _price
  FROM public.order_items oi WHERE oi.order_id = _created.order_id;
  SELECT o.price_snapshot->'lines'->0 INTO _snapshot
  FROM public.orders o WHERE o.id = _created.order_id;
  IF _price <> 11400 OR _snapshot->>'source' <> 'base_price_fallback'
     OR _snapshot->>'source_tier' <> 'wholesale_wholesale' THEN
    RAISE EXCEPTION 'retail_base_fallback_failed: price %, snapshot %', _price, _snapshot;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000002', true);
  SELECT * INTO _created
  FROM public.create_order(
    '[{"product_id":"30000000-0000-4000-8000-000000000002","quantity":1}]'::jsonb,
    'base fallback wholesale'
  );
  SELECT oi.unit_price INTO _price
  FROM public.order_items oi WHERE oi.order_id = _created.order_id;
  SELECT o.price_snapshot->'lines'->0 INTO _snapshot
  FROM public.orders o WHERE o.id = _created.order_id;
  IF _price <> 11400 OR _snapshot->>'source' <> 'base_price_fallback'
     OR _snapshot->>'source_tier' <> 'wholesale_wholesale' THEN
    RAISE EXCEPTION 'wholesale_base_fallback_failed: price %, snapshot %', _price, _snapshot;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000003', true);
  SELECT * INTO _created
  FROM public.create_order(
    '[{"product_id":"30000000-0000-4000-8000-000000000003","quantity":1}]'::jsonb,
    'explicit wholesale override'
  );
  SELECT oi.unit_price INTO _price
  FROM public.order_items oi WHERE oi.order_id = _created.order_id;
  SELECT o.price_snapshot->'lines'->0 INTO _snapshot
  FROM public.orders o WHERE o.id = _created.order_id;
  IF _price <> 12540 OR _snapshot->>'source' <> 'product_prices'
     OR _snapshot->>'source_tier' <> 'wholesale' THEN
    RAISE EXCEPTION 'tier_override_did_not_win: price %, snapshot %', _price, _snapshot;
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000004', true);
  _rejected := false;
  BEGIN
    PERFORM public.create_order(
      '[{"product_id":"30000000-0000-4000-8000-000000000004","quantity":1}]'::jsonb,
      'must not use foreign organization price'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'price_missing_or_invalid' THEN
      _rejected := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT _rejected THEN
    RAISE EXCEPTION 'cross_organization_base_fallback_was_allowed';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000005', true);
  _rejected := false;
  BEGIN
    PERFORM public.create_order(
      '[{"product_id":"30000000-0000-4000-8000-000000000005","quantity":1}]'::jsonb,
      'zero override must be rejected'
    );
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM = 'price_missing_or_invalid' THEN
      _rejected := true;
    ELSE
      RAISE;
    END IF;
  END;
  IF NOT _rejected THEN
    RAISE EXCEPTION 'zero_tier_override_fell_back_to_base';
  END IF;
END;
$test$;

ALTER TABLE public.products ENABLE TRIGGER test_delay_product_insert;

SELECT 'PASS: base price fallback, explicit tier priority, invalid override rejection, tenant isolation' AS verification;
