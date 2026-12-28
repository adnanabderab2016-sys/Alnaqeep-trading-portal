BEGIN;
CREATE OR REPLACE FUNCTION public.freeze_subscription_owner()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  new_row jsonb := to_jsonb(NEW);
  old_row jsonb := to_jsonb(OLD);
BEGIN
  IF new_row -> 'subscription_owner_name' IS DISTINCT FROM old_row -> 'subscription_owner_name'
     OR new_row -> 'subscription_owner_email' IS DISTINCT FROM old_row -> 'subscription_owner_email'
     OR new_row -> 'workspace_name' IS DISTINCT FROM old_row -> 'workspace_name' THEN
    RAISE EXCEPTION 'ملكية النظام ثابتة ومعتمدة، ولا يُسمح بتغيير المالك أو إضافة مالك آخر.';
  END IF;
  RETURN NEW;
END;
$function$;

ALTER TABLE public.admin_settings
  ALTER COLUMN store_name SET DEFAULT 'بوابة النقيب للمواد الغذائية';
UPDATE public.admin_settings
SET store_name = 'بوابة النقيب للمواد الغذائية'
WHERE id = 1
  AND (store_name ILIKE '%العامري%' OR store_name ILIKE '%AL-AMERI%' OR store_name ILIKE '%ALAMERI%');
COMMIT;
