-- Scope directly callable role predicates to the authenticated actor.
-- These helpers remain executable by authenticated because RLS policies and
-- SECURITY DEFINER workflows use them; they must never reveal another user's
-- roles/permissions through caller-supplied UUIDs.
BEGIN;

CREATE OR REPLACE FUNCTION public.is_admin_any(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _uid)
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_roles
      WHERE user_id = _uid
        AND role IN ('admin', 'system_admin')
    );
$function$;

CREATE OR REPLACE FUNCTION public.is_system_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _user_id)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _user_id AND role::text = 'system_admin'
    );
$function$;

CREATE OR REPLACE FUNCTION public.is_staff(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _user_id)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _user_id
        AND role::text IN (
          'admin', 'system_admin', 'manager',
          'warehouse', 'accountant', 'customer_manager'
        )
    );
$function$;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _user_id)
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_roles
      WHERE user_id = _user_id
        AND role::text = _role::text
    );
$function$;

CREATE OR REPLACE FUNCTION public.has_permission(_uid uuid, _perm text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _uid)
    )
    AND EXISTS (
      SELECT 1
      FROM public.user_roles ur
      JOIN public.role_permissions rp
        ON rp.role::text = ur.role::text
      WHERE ur.user_id = _uid
        AND rp.permission = _perm
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_edit_prices(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _user_id)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _user_id
        AND role::text IN ('admin', 'system_admin')
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_edit_stock(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _user_id)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _user_id
        AND role::text IN ('admin', 'system_admin', 'warehouse')
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_manage_catalog(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _uid)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _uid
        AND role::text IN ('admin', 'system_admin', 'manager')
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_manage_customers(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _uid)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _uid
        AND role::text IN ('admin', 'system_admin', 'customer_manager')
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_manage_orders(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _uid)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _uid
        AND role::text IN ('admin', 'system_admin', 'manager', 'accountant')
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_run_import(_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT
    (
      COALESCE(auth.role(), '') = 'service_role'
      OR (auth.uid() IS NOT NULL AND auth.uid() = _uid)
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles
      WHERE user_id = _uid
        AND role::text IN ('admin', 'system_admin')
    );
$function$;

CREATE OR REPLACE FUNCTION public.can_import(_uid uuid, _table text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND (auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM _uid) THEN
    RETURN false;
  END IF;

  IF public.is_admin_any(_uid) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _uid AND role::text = 'warehouse'
  ) AND _table IN ('ai_stock_snapshot', 'ai_stock_movements_snapshot') THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _uid AND role::text = 'accountant'
  ) AND _table IN (
    'ai_supplier_obligations_snapshot', 'ai_customer_receivables_snapshot',
    'ai_cashiers_snapshot', 'ai_sales_snapshot', 'ai_purchases_snapshot'
  ) THEN
    RETURN true;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _uid AND role::text = 'manager'
  ) AND _table IN ('products', 'categories', 'product_prices', 'ai_products_snapshot') THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$function$;

COMMENT ON FUNCTION public.is_admin_any(uuid) IS
  'Role predicate is self-scoped for authenticated callers; service_role may inspect any user.';
COMMENT ON FUNCTION public.is_system_admin(uuid) IS
  'Role predicate is self-scoped for authenticated callers; service_role may inspect any user.';
COMMENT ON FUNCTION public.is_staff(uuid) IS
  'Role predicate is self-scoped for authenticated callers; service_role may inspect any user.';
COMMENT ON FUNCTION public.has_role(uuid, public.app_role) IS
  'Role predicate is self-scoped for authenticated callers; service_role may inspect any user.';
COMMENT ON FUNCTION public.has_permission(uuid, text) IS
  'Permission predicate is self-scoped for authenticated callers; service_role may inspect any user.';

COMMIT;
