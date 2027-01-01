-- Security hardening for the dedicated Alnaqeep Supabase project.
-- Keep the current authenticated/service-role grants; remove public/anonymous
-- invocation of SECURITY DEFINER functions and prevent unsafe future defaults.
DO $$
DECLARE
  target_fn record;
  revoked_count integer := 0;
BEGIN
  FOR target_fn IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon',
      target_fn.signature
    );
    revoked_count := revoked_count + 1;
  END LOOP;

  RAISE NOTICE 'Revoked anonymous execution on % SECURITY DEFINER functions', revoked_count;
END;
$$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Keep extension code outside the exposed public API schema.
ALTER EXTENSION pg_trgm SET SCHEMA extensions;
