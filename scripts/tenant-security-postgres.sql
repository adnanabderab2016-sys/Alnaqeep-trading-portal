\set ON_ERROR_STOP on

-- Run after import-rpc-postgres-fixture.sql on a disposable PostgreSQL 17 DB.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS full_name text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

DO $$
BEGIN
  CREATE TYPE public.app_role AS ENUM (
    'admin', 'system_admin', 'manager', 'warehouse',
    'accountant', 'customer_manager', 'customer'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END;
$$;

CREATE TABLE public.user_roles (
  user_id uuid NOT NULL,
  role text NOT NULL,
  UNIQUE (user_id, role)
);

CREATE TABLE public.role_permissions (
  role text NOT NULL,
  permission text NOT NULL,
  UNIQUE (role, permission)
);

CREATE TABLE public.user_devices (
  user_id uuid PRIMARY KEY,
  device_id text NOT NULL,
  device_label text,
  user_agent text,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  email text,
  raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE OR REPLACE FUNCTION public.is_admin_any(_uid uuid)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _uid AND role IN ('admin', 'system_admin')
  )
$$;

CREATE OR REPLACE FUNCTION public.can_manage_customers(_uid uuid)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _uid
      AND role IN ('admin', 'system_admin', 'customer_manager')
  )
$$;

CREATE OR REPLACE FUNCTION public.is_system_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role = 'system_admin'
  )
$$;

CREATE OR REPLACE FUNCTION public.is_staff(_user_id uuid)
RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN (
        'admin', 'system_admin', 'manager',
        'warehouse', 'accountant', 'customer_manager'
      )
  )
$$;

CREATE OR REPLACE FUNCTION public.fixture_auth_user_created()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RETURN NEW;
END;
$$;

CREATE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.fixture_auth_user_created();

INSERT INTO auth.users(id, email, raw_user_meta_data) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'admin-a@example.test',
   '{"full_name":"Admin A","phone":"700000001"}'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'admin-b@example.test',
   '{"full_name":"Admin B","phone":"700000002"}'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'system-admin@example.test',
   '{"full_name":"System Admin","phone":"700000003"}'),
  ('dddddddd-dddd-4ddd-8ddd-ddddddddddd4', 'pending-repair@example.test',
   '{"full_name":"Pending repair","phone":"700000004"}');

INSERT INTO public.profiles(id, tier, is_approved, organization_id, full_name, phone) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'retail', true, 'org-a', 'Admin A', '700000001'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'retail', true, 'org-b', 'Admin B', '700000002'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'retail', true, 'org-a', 'System Admin', '700000003');

INSERT INTO public.user_roles(user_id, role) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'admin'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'admin'),
  ('cccccccc-cccc-4ccc-8ccc-ccccccccccc3', 'system_admin');

INSERT INTO public.role_permissions(role, permission)
VALUES ('admin', 'catalog.manage');

\i supabase/migrations/20270101042000_scope_role_predicate_rpc_to_actor.sql

-- Authenticated role predicates may inspect only the caller's own grants.
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
SET request.jwt.claim.role = 'authenticated';
SET app.test_org = 'org-a';

DO $$
DECLARE
  _self uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  _other uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
BEGIN
  IF NOT public.is_admin_any(_self)
     OR public.is_admin_any(_other) THEN
    RAISE EXCEPTION 'admin_role_predicate_not_self_scoped';
  END IF;
  IF public.is_system_admin(_other) OR NOT public.is_staff(_self) THEN
    RAISE EXCEPTION 'system_admin_or_staff_predicate_scope_invalid';
  END IF;
  IF NOT public.has_role(_self, 'admin'::public.app_role)
     OR public.has_role(_other, 'admin'::public.app_role) THEN
    RAISE EXCEPTION 'has_role_predicate_not_self_scoped';
  END IF;
  IF NOT public.has_permission(_self, 'catalog.manage')
     OR public.has_permission(_other, 'catalog.manage') THEN
    RAISE EXCEPTION 'has_permission_predicate_not_self_scoped';
  END IF;
  IF NOT public.can_edit_prices(_self) OR public.can_edit_prices(_other)
     OR NOT public.can_edit_stock(_self) OR public.can_edit_stock(_other)
     OR NOT public.can_manage_catalog(_self) OR public.can_manage_catalog(_other)
     OR NOT public.can_manage_customers(_self) OR public.can_manage_customers(_other)
     OR NOT public.can_manage_orders(_self) OR public.can_manage_orders(_other)
     OR NOT public.can_run_import(_self) OR public.can_run_import(_other)
     OR NOT public.can_import(_self, 'products')
     OR public.can_import(_other, 'products') THEN
    RAISE EXCEPTION 'authorization_predicate_not_self_scoped';
  END IF;
END;
$$;

-- Trusted backend service_role retains the ability to inspect target-user roles.
SET request.jwt.claim.sub = '';
SET request.jwt.claim.role = 'service_role';
DO $$
BEGIN
  IF NOT public.is_admin_any('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2')
     OR NOT public.can_manage_orders('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2') THEN
    RAISE EXCEPTION 'service_role_role_inspection_regressed';
  END IF;
END;
$$;

SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
SET request.jwt.claim.role = 'authenticated';
SET app.test_org = 'org-a';

INSERT INTO public.user_devices(user_id, device_id, device_label) VALUES
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', 'DEVICE-ORG-A', 'Org A owner device'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', 'DEVICE-ORG-B', 'Org B owner device');

\i supabase/migrations/20261231010000_harden_tenant_scoped_device_and_health_rpcs.sql

-- Prove an organization admin cannot unbind another organization's device.
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
SET request.jwt.claim.role = 'authenticated';
SET app.test_org = 'org-a';

DO $$
BEGIN
  BEGIN
    PERFORM public.unbind_user_device(
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
    );
    RAISE EXCEPTION 'cross_tenant_device_unbind_was_allowed';
  EXCEPTION
    WHEN SQLSTATE 'P0002' THEN NULL;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_devices
    WHERE user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
  ) THEN
    RAISE EXCEPTION 'cross_tenant_device_was_deleted';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.audit_logs
    WHERE entity_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'
      AND action = 'device_unbound'
  ) THEN
    RAISE EXCEPTION 'cross_tenant_device_unbind_audit_was_written';
  END IF;
END;
$$;

-- Same-tenant device unbind still works and records the owning organization.
INSERT INTO auth.users(id, email, raw_user_meta_data)
VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
  'customer-a@example.test',
  '{"full_name":"Customer A","phone":"700000005"}'
);
INSERT INTO public.profiles(id, tier, is_approved, organization_id, full_name, phone)
VALUES (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',
  'retail', true, 'org-a', 'Customer A', '700000005'
);
INSERT INTO public.user_roles(user_id, role)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5', 'customer');
INSERT INTO public.user_devices(user_id, device_id, device_label)
VALUES ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5', 'DEVICE-CUSTOMER-A', 'Customer A device');

SELECT public.unbind_user_device('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5');

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.user_devices
    WHERE user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5'
  ) THEN
    RAISE EXCEPTION 'same_tenant_device_unbind_failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.audit_logs
    WHERE entity_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5'
      AND action = 'device_unbound'
      AND organization_id = 'org-a'
  ) THEN
    RAISE EXCEPTION 'same_tenant_device_unbind_audit_missing_or_unscoped';
  END IF;
END;
$$;

-- Tenant admins are denied the global Auth repair; system admins can still run it.
DO $$
BEGIN
  BEGIN
    PERFORM public.heal_missing_profiles();
    RAISE EXCEPTION 'tenant_admin_global_profile_repair_was_allowed';
  EXCEPTION
    WHEN SQLSTATE '42501' THEN NULL;
  END;

  IF EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4'
  ) THEN
    RAISE EXCEPTION 'tenant_admin_global_profile_repair_wrote_profile';
  END IF;
END;
$$;

SET request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
SELECT * FROM public.heal_missing_profiles();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4'
      AND organization_id = 'default'
      AND is_approved IS FALSE
  ) THEN
    RAISE EXCEPTION 'system_admin_profile_repair_failed';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd4'
      AND role = 'customer'
  ) THEN
    RAISE EXCEPTION 'system_admin_customer_role_repair_failed';
  END IF;
END;
$$;

-- Add B-only integrity defects and a still-missing Auth profile.
INSERT INTO public.profiles(id, tier, is_approved, organization_id, full_name, phone)
VALUES (
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6',
  'retail', true, 'org-b', 'Orphan profile B', '700000006'
);

INSERT INTO auth.users(id, email, raw_user_meta_data)
VALUES (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee7',
  'still-missing@example.test',
  '{"full_name":"Still missing","phone":"700000007"}'
);

INSERT INTO public.orders(user_id, organization_id, tier, total, status)
VALUES (
  'ffffffff-ffff-4fff-8fff-fffffffffff8',
  'org-b', 'retail', 0, 'pending'
);

INSERT INTO public.products(sku, name, organization_id, stock, is_active, stock_known)
VALUES ('TENANT-B-NO-PRICE', 'Tenant B no price', 'org-b', 0, true, true);

-- Ordinary organization staff must see only their own integrity counts.
SET request.jwt.claim.sub = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
SET app.test_org = 'org-a';

DO $$
DECLARE
  _checks jsonb;
BEGIN
  SELECT jsonb_object_agg(check_name, jsonb_build_object('status', status, 'details', details))
    INTO _checks
  FROM public.system_health_check();

  IF _checks->'missing_profiles'->>'status' <> 'UNKNOWN' THEN
    RAISE EXCEPTION 'tenant_health_exposed_global_auth_count: %', _checks;
  END IF;
  IF _checks->'orphan_profiles'->>'status' <> 'OK' THEN
    RAISE EXCEPTION 'tenant_health_exposed_other_org_orphan_profile: %', _checks;
  END IF;
  IF _checks->'orphan_orders'->>'status' <> 'OK' THEN
    RAISE EXCEPTION 'tenant_health_exposed_other_org_orphan_order: %', _checks;
  END IF;
  IF _checks->'products_without_prices'->>'status' <> 'OK' THEN
    RAISE EXCEPTION 'tenant_health_exposed_other_org_unpriced_product: %', _checks;
  END IF;
END;
$$;

-- Tenant B sees its own problems, while system_admin alone sees global Auth gaps.
SET request.jwt.claim.sub = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
SET app.test_org = 'org-b';

DO $$
DECLARE
  _checks jsonb;
BEGIN
  SELECT jsonb_object_agg(check_name, jsonb_build_object('status', status, 'details', details))
    INTO _checks
  FROM public.system_health_check();

  IF _checks->'orphan_profiles'->>'status' <> 'WARN' THEN
    RAISE EXCEPTION 'tenant_b_orphan_profile_not_detected: %', _checks;
  END IF;
  IF _checks->'orphan_orders'->>'status' <> 'FAIL' THEN
    RAISE EXCEPTION 'tenant_b_orphan_order_not_detected: %', _checks;
  END IF;
  IF _checks->'products_without_prices'->>'status' <> 'WARN' THEN
    RAISE EXCEPTION 'tenant_b_unpriced_product_not_detected: %', _checks;
  END IF;
END;
$$;

SET request.jwt.claim.sub = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
SET app.test_org = 'org-a';

DO $$
DECLARE
  _checks jsonb;
BEGIN
  SELECT jsonb_object_agg(check_name, jsonb_build_object('status', status, 'details', details))
    INTO _checks
  FROM public.system_health_check();

  IF _checks->'missing_profiles'->>'status' <> 'WARN'
     OR _checks->'missing_profiles'->>'details' NOT LIKE '%1%' THEN
    RAISE EXCEPTION 'system_admin_global_missing_profile_check_failed: %', _checks;
  END IF;
END;
$$;

SELECT 'PASS: tenant-scoped device unbind, system-admin-only global profile repair, and organization-scoped health checks' AS verification;
