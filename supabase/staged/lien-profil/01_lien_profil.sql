-- Lien de profil lisible : /blade/profil/lcs-barber au lieu de l'identifiant.
-- Les anciens noms restent valables après un changement de nom ; un nom pris n'est jamais réattribué.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.blade_provider_slugs (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(slug) <= 60),
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  current_since timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX blade_provider_slugs_provider_idx ON public.blade_provider_slugs (provider_id, current_since DESC);
ALTER TABLE public.blade_provider_slugs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_provider_slugs FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.blade_slugify(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp
AS $f$
  SELECT coalesce(nullif(trim(both '-' FROM left(trim(both '-' FROM regexp_replace(
    regexp_replace(translate(replace(replace(lower(coalesce(p_name, '')), 'œ', 'oe'), 'æ', 'ae'),
      'àáâãäåçèéêëìíîïñòóôõöùúûüýÿ', 'aaaaaaceeeeiiiinooooouuuuyy'), '[''’‘`´]', '', 'g'),
    '[^a-z0-9]+', '-', 'g')), 50)), ''), 'pro')
$f$;

-- Donne au prestataire le nom court de son nom affiché, ou le suivant libre (-2, -3…).
CREATE FUNCTION public.blade_assign_slug(p_provider uuid, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE base text := public.blade_slugify(p_name); candidate text := base; n integer := 1; owner uuid;
BEGIN
  LOOP
    INSERT INTO public.blade_provider_slugs (slug, provider_id) VALUES (candidate, p_provider)
      ON CONFLICT (slug) DO UPDATE SET current_since = clock_timestamp()
      WHERE blade_provider_slugs.provider_id = p_provider
      RETURNING provider_id INTO owner;
    EXIT WHEN owner IS NOT NULL;
    n := n + 1; candidate := base || '-' || n;
  END LOOP;
  -- Dix noms au plus par prestataire, pour qu'un compte ne réserve pas tous les noms.
  DELETE FROM public.blade_provider_slugs WHERE slug IN (
    SELECT s.slug FROM public.blade_provider_slugs s WHERE s.provider_id = p_provider ORDER BY s.current_since DESC OFFSET 10);
END $f$;

CREATE FUNCTION public.blade_provider_slug_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.display_name IS DISTINCT FROM OLD.display_name THEN
    PERFORM public.blade_assign_slug(NEW.id, NEW.display_name);
  END IF;
  RETURN NULL;
END $f$;
CREATE TRIGGER blade_provider_slug AFTER INSERT OR UPDATE OF display_name ON public.blade_providers
  FOR EACH ROW EXECUTE FUNCTION public.blade_provider_slug_trigger();

-- Les plus anciens comptes gardent le nom sans numéro.
DO $init$ DECLARE r record; BEGIN
  FOR r IN SELECT id, display_name FROM public.blade_providers ORDER BY created_at, id LOOP
    PERFORM public.blade_assign_slug(r.id, r.display_name);
  END LOOP;
END $init$;

-- Nom court ou identifiant → profil. Même visibilité que blade_public_page ; que des données déjà publiques.
CREATE FUNCTION public.blade_profile_link(p_ref text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE pid uuid;
BEGIN
  IF p_ref ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' THEN pid := p_ref::uuid;
  ELSE SELECT provider_id INTO pid FROM public.blade_provider_slugs WHERE slug = lower(left(p_ref, 60)); END IF;
  RETURN (SELECT jsonb_build_object('provider_id', p.id, 'name', coalesce(p.display_name, 'Professionnel'),
      'slug', (SELECT s.slug FROM public.blade_provider_slugs s WHERE s.provider_id = p.id ORDER BY s.current_since DESC LIMIT 1),
      'city', nullif(btrim(pg.city), ''), 'logo_path', nullif(pg.logo_path, ''))
    FROM public.blade_providers p LEFT JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
    WHERE p.id = pid AND p.status = 'active' AND (p.opt_searchable OR p.id IS NOT DISTINCT FROM public.blade_my_provider_id()));
END $f$;

REVOKE ALL ON FUNCTION public.blade_slugify(text), public.blade_assign_slug(uuid, text), public.blade_provider_slug_trigger(),
  public.blade_profile_link(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_profile_link(text) TO anon, authenticated;
COMMIT;
