-- Niveau d'expérience du prestataire (débutant, intermédiaire, confirmé), public comme le métier.
-- APPLIQUÉE le 2026-12-23 (testée avant dans une transaction annulée, retour arrière compris : test_corps.sql).
-- Additive : une colonne facultative et trois fonctions. Aucune fonction existante n'est modifiée.
--   blade_provider_levels()  lecture publique des comptes actifs visibles ; tous pour le superadmin
--   blade_my_level()         son propre niveau (connecté)
--   blade_set_level(n, p)    p NULL : sa propre ligne ; sinon réservé au superadmin
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Après un retour arrière, la colonne level_retire (et sa contrainte) est reprise avec ses valeurs.
DO $c$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_providers' AND column_name = 'level_retire') THEN
    ALTER TABLE public.blade_providers RENAME COLUMN level_retire TO level;
  ELSE
    ALTER TABLE public.blade_providers ADD COLUMN level text
      CONSTRAINT blade_providers_level_check CHECK (level IN ('debutant', 'intermediaire', 'confirme'));
  END IF;
END $c$;
COMMENT ON COLUMN public.blade_providers.level IS 'Niveau déclaré par le prestataire ou corrigé par le superadmin. Public. Écrit seulement par blade_set_level.';

CREATE FUNCTION public.blade_provider_levels() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_object_agg(p.id, p.level), '{}'::jsonb) FROM public.blade_providers p
  WHERE p.level IS NOT NULL AND ((p.status = 'active' AND p.opt_searchable) OR public.is_superadmin() IS TRUE)
$$;
CREATE FUNCTION public.blade_my_level() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  RETURN (SELECT p.level FROM public.blade_providers p WHERE p.user_id = auth.uid());
END $$;
CREATE FUNCTION public.blade_set_level(p_level text, p_provider uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR (p_provider IS NOT NULL AND public.is_superadmin() IS NOT TRUE) THEN
    RAISE EXCEPTION 'Accès refusé' USING ERRCODE = '42501';
  END IF;
  IF p_level IS NOT NULL AND p_level NOT IN ('debutant', 'intermediaire', 'confirme') THEN
    RAISE EXCEPTION 'Niveau invalide' USING ERRCODE = '22023';
  END IF;
  UPDATE public.blade_providers SET level = p_level
    WHERE CASE WHEN p_provider IS NULL THEN user_id = auth.uid() ELSE id = p_provider END;
  IF NOT FOUND THEN RAISE EXCEPTION 'Compte prestataire introuvable' USING ERRCODE = '42501'; END IF;
END $$;

REVOKE ALL ON FUNCTION public.blade_provider_levels(), public.blade_my_level(), public.blade_set_level(text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_provider_levels() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_my_level(), public.blade_set_level(text, uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
