-- Restrict one-time owner bootstrap RPCs to the trusted server-side service role.
-- The application calls these functions through the service-role Supabase client only.
BEGIN;

REVOKE EXECUTE ON FUNCTION public.owner_bootstrap_status() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_owner_bootstrap() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.finish_owner_bootstrap(uuid, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.owner_bootstrap_status() TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_owner_bootstrap() TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_owner_bootstrap(uuid, boolean) TO service_role;

-- Ensure the password-reuse check is atomic under concurrent signups.
-- Current data was checked for duplicate fingerprints before adding this index.
CREATE UNIQUE INDEX IF NOT EXISTS password_fingerprints_fingerprint_uidx
  ON public.password_fingerprints (fingerprint);

COMMIT;
