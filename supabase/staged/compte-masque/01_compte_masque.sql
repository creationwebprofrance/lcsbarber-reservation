-- Un compte masqué de la recherche (opt_searchable = false) ne laisse plus lire sa page ni ses médias par l'API.
-- Le site n'est pas concerné : il lit les pages par blade_public_page, déjà fermée pour ces comptes.
-- APPLIQUÉE le 2026-12-23. Aucune donnée modifiée. Le propriétaire garde sa lecture.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE FUNCTION public.blade_provider_listed(p_provider uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.blade_providers WHERE id = p_provider AND status = 'active' AND opt_searchable)
$$;
REVOKE ALL ON FUNCTION public.blade_provider_listed(uuid) FROM PUBLIC, service_role;
GRANT EXECUTE ON FUNCTION public.blade_provider_listed(uuid) TO anon, authenticated;
ALTER POLICY "Active provider pages are public" ON public.blade_provider_pages
  USING (public.blade_provider_listed(provider_id) OR public.blade_owns_provider(provider_id));
DO $m$
DECLARE d text := pg_get_functiondef('public.blade_media_published(text)'::regprocedure); k text := 'p.id = pg.provider_id AND p.status = ''active''';
BEGIN
  IF (length(d) - length(replace(d, k, ''))) <> length(k) OR position('opt_searchable' IN d) > 0 THEN RAISE EXCEPTION 'blade_media_published a changé'; END IF;
  EXECUTE replace(d, k, k || ' AND p.opt_searchable');
END $m$;
COMMIT;
