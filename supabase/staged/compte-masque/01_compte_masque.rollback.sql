BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER POLICY "Active provider pages are public" ON public.blade_provider_pages USING (public.blade_provider_active(provider_id));
DROP FUNCTION public.blade_provider_listed(uuid);
DO $m$
DECLARE d text := pg_get_functiondef('public.blade_media_published(text)'::regprocedure);
BEGIN
  EXECUTE replace(d, ' AND p.opt_searchable', '');
END $m$;
COMMIT;
