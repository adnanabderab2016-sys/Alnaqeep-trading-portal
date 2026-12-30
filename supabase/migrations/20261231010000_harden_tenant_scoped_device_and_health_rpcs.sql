-- Keep privileged device and repair RPCs inside the caller's organization.
-- This migration is additive and does not alter existing business rows.

CREATE OR REPLACE FUNCTION public.unbind_user_device(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text := public.current_org_id();
  _deleted integer := 0;
BEGIN
  IF _uid IS NULL
     OR _org IS NULL
     OR NOT (public.is_admin_any(_uid) OR public.can_manage_customers(_uid)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- SECURITY DEFINER bypasses RLS. Resolve the target through its owning
  -- profile and enforce the tenant predicate in the mutation itself.
  DELETE FROM public.user_devices AS d
  USING public.profiles AS p
  WHERE d.user_id = _user_id
    AND p.id = d.user_id
    AND p.organization_id = _org;

  GET DIAGNOSTICS _deleted = ROW_COUNT;
  IF _deleted = 0 THEN
    RAISE EXCEPTION 'target_user_not_found_or_device_missing'
      USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.audit_logs (
    actor_id, action, entity, entity_id, meta, organization_id
  )
  VALUES (
    _uid,
    'device_unbound',
    'user_device',
    _user_id::text,
    '{}'::jsonb,
    _org
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.heal_missing_profiles()
RETURNS TABLE(healed_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  n integer := 0;
BEGIN
  -- This routine scans the global Auth directory and therefore is not a
  -- tenant-admin operation. Only system administrators or service_role may
  -- invoke it. Ordinary organization admins must never repair all tenants.
  IF COALESCE(auth.role(), '') <> 'service_role'
     AND NOT public.is_system_admin(auth.uid()) THEN
    RAISE EXCEPTION 'unauthorized_global_profile_repair'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.profiles (id, full_name, phone, tier, is_approved)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', 'مستخدم'),
    COALESCE(u.raw_user_meta_data->>'phone', u.email),
    COALESCE(
      NULLIF(u.raw_user_meta_data->>'tier', '')::public.customer_tier,
      'retail'
    ),
    false
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  WHERE p.id IS NULL;

  GET DIAGNOSTICS n = ROW_COUNT;

  INSERT INTO public.user_roles (user_id, role)
  SELECT u.id, 'customer'
  FROM auth.users u
  LEFT JOIN public.user_roles r ON r.user_id = u.id
  WHERE r.user_id IS NULL
  ON CONFLICT DO NOTHING;

  healed_count := n;
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.system_health_check()
RETURNS TABLE(check_name text, status text, details text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  _uid uuid := auth.uid();
  _org text := public.current_org_id();
BEGIN
  IF _uid IS NULL OR NOT public.is_staff(_uid) THEN
    RAISE EXCEPTION 'unauthorized_health_check'
      USING ERRCODE = '42501';
  END IF;
  IF _org IS NULL THEN
    RAISE EXCEPTION 'organization_not_assigned'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    'orphan_profiles'::text,
    CASE WHEN count(*) = 0 THEN 'OK' ELSE 'WARN' END,
    'Profiles without auth.users in this organization: ' || count(*)::text
  FROM public.profiles p
  LEFT JOIN auth.users u ON u.id = p.id
  WHERE p.organization_id = _org
    AND u.id IS NULL;

  IF public.is_system_admin(_uid) THEN
    RETURN QUERY
    SELECT
      'missing_profiles'::text,
      CASE WHEN count(*) = 0 THEN 'OK' ELSE 'WARN' END,
      'auth.users without profile (global system check): ' || count(*)::text
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE p.id IS NULL;
  ELSE
    -- The Auth directory is global; do not disclose other organizations'
    -- missing-profile counts to ordinary organization staff.
    RETURN QUERY
    SELECT
      'missing_profiles'::text,
      'UNKNOWN'::text,
      'يتطلب هذا الفحص صلاحية مدير النظام لأنه يشمل حسابات Auth لجميع المؤسسات.'::text;
  END IF;

  RETURN QUERY
  SELECT
    'orphan_orders'::text,
    CASE WHEN count(*) = 0 THEN 'OK' ELSE 'FAIL' END,
    'Orders without profile in this organization: ' || count(*)::text
  FROM public.orders o
  LEFT JOIN public.profiles p ON p.id = o.user_id
  WHERE o.organization_id = _org
    AND (p.id IS NULL OR p.organization_id IS DISTINCT FROM _org);

  RETURN QUERY
  SELECT
    'products_without_prices'::text,
    CASE WHEN count(*) = 0 THEN 'OK' ELSE 'WARN' END,
    'Active products missing prices in this organization: ' || count(*)::text
  FROM public.products pr
  WHERE pr.organization_id = _org
    AND pr.is_active IS TRUE
    AND pr.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.product_prices pp
      WHERE pp.product_id = pr.id
        AND pp.organization_id = _org
    );

  RETURN QUERY
  SELECT
    'trigger_handle_new_user'::text,
    CASE WHEN count(*) > 0 THEN 'OK' ELSE 'FAIL' END,
    'on_auth_user_created trigger present'
  FROM pg_trigger
  WHERE tgname = 'on_auth_user_created'
    AND NOT tgisinternal;
END;
$function$;
