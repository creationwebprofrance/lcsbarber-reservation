-- Les liens avec identifiant continuent de marcher. Les noms courts sont gardés dans une table renommée.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER blade_provider_slug ON public.blade_providers;
DROP FUNCTION public.blade_provider_slug_trigger();
DROP FUNCTION public.blade_assign_slug(uuid, text);
DROP FUNCTION public.blade_profile_link(text);
DROP FUNCTION public.blade_slugify(text);
ALTER INDEX public.blade_provider_slugs_provider_idx RENAME TO blade_provider_slugs_rb_provider_idx;
ALTER TABLE public.blade_provider_slugs RENAME CONSTRAINT blade_provider_slugs_pkey TO blade_provider_slugs_rb_pkey;
ALTER TABLE public.blade_provider_slugs RENAME TO blade_provider_slugs_rollback;
COMMIT;
