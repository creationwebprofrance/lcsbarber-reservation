-- Les niveaux saisis sont gardés dans level_retire. Le front masque alors les niveaux tout seul.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.blade_set_level(text, uuid);
DROP FUNCTION public.blade_my_level();
DROP FUNCTION public.blade_provider_levels();
ALTER TABLE public.blade_providers RENAME COLUMN level TO level_retire;
NOTIFY pgrst, 'reload schema';
COMMIT;
