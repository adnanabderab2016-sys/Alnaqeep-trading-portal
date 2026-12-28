BEGIN;
ALTER TABLE public.admin_settings
  ALTER COLUMN store_name SET DEFAULT 'بوابة النقيب للمواد الغذائية';
UPDATE public.admin_settings
SET store_name = 'بوابة النقيب للمواد الغذائية'
WHERE id = 1
  AND (store_name ILIKE '%العامري%' OR store_name ILIKE '%AL-AMERI%' OR store_name ILIKE '%ALAMERI%');
COMMIT;
