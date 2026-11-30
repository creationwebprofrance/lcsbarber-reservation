-- Retour arrière de 01_avis_profil.sql.
-- NON APPLIQUÉ. À lancer seulement avec l'accord de l'utilisateur, APRÈS avoir retiré du site (et des
-- fonctions edge) tout appel à blade_review_form, blade_review_submit, blade_public_reviews,
-- blade_my_profile_checklist et toute écriture dans blade_reviews (sinon ces appels échouent).
--
-- Ce que fait le fichier :
--   1. Remet blade_public_providers() et blade_provider_visible(uuid) EXACTEMENT telles qu'avant
--      (pg_get_functiondef du 2026-11-30, md5 8c6beeb520c2f72192aa803abf4f3f77 et
--      ae69f8ca1c7d006cbb620d432934651c) : les pros au profil incomplet redeviennent visibles et
--      cherchables comme avant. CREATE OR REPLACE conserve les EXECUTE (anon, authenticated, service_role).
--   2. Supprime les 5 nouvelles fonctions (aucune donnée) : blade_my_profile_checklist,
--      blade_review_form, blade_review_submit, blade_public_reviews, blade_profile_checklist.
--   3. NE SUPPRIME PAS la table : public.blade_reviews est RENOMMÉE blade_reviews_rollback_AAAAMMJJ
--      (date du jour à Paris) ; ses index et contraintes nommées reçoivent le suffixe _rb_AAAAMMJJ pour
--      libérer les noms (la migration peut ensuite être rejouée). Les avis restent en base, lisibles par
--      service_role seulement (RLS activée, aucun droit pour anon ni authenticated).
--      Une suppression définitive (DROP TABLE) reste une décision séparée de l'utilisateur.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'table absente : public.blade_reviews' WHERE to_regclass('public.blade_reviews') IS NULL
--   UNION ALL SELECT 'table de retour arriere du jour existe deja'
--     WHERE to_regclass('public.blade_reviews_rollback_' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD')) IS NOT NULL
--   UNION ALL SELECT 'fonction modifiee depuis la migration : ' || p.proname FROM pg_proc p
--     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('blade_public_providers', 'blade_provider_visible')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('2a121098b938a0ca5e1eea51deec4331', '6ebb3718a32efe786696adb49c42e3f7');
-- La même garde est rejouée en tête de la transaction.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regclass('public.blade_reviews') IS NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : public.blade_reviews absente (migration non appliquée ou déjà annulée)';
  END IF;
  IF to_regclass('public.blade_reviews_rollback_' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD')) IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : une table blade_reviews_rollback du jour existe déjà';
  END IF;
  IF (SELECT md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure))) IS DISTINCT FROM '2a121098b938a0ca5e1eea51deec4331'
     OR (SELECT md5(pg_get_functiondef('public.blade_provider_visible(uuid)'::regprocedure))) IS DISTINCT FROM '6ebb3718a32efe786696adb49c42e3f7' THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_public_providers ou blade_provider_visible a changé depuis la migration';
  END IF;
END $g$;

-- 1. Définitions d'origine (pg_get_functiondef du 2026-11-30, telles quelles).
CREATE OR REPLACE FUNCTION public.blade_public_providers()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(t.x ORDER BY t.is_premium DESC, t.name, t.provider_id), '[]'::jsonb) FROM (
    SELECT pp.provider_id, pp.name, (public.blade_effective_plan(pp.provider_id) = 'premium') AS is_premium,
      jsonb_build_object('provider_id', pp.provider_id, 'name', pp.name, 'city', pp.city, 'zone', pp.zone,
        'home', pp.home, 'near', pp.near, 'photo_path', pp.photo_path, 'latitude', pp.latitude, 'longitude', pp.longitude,
        'booking_path', pp.booking_path, 'is_premium', public.blade_effective_plan(pp.provider_id) = 'premium') AS x
    FROM public.blade_public_profiles pp JOIN public.blade_providers p ON p.id = pp.provider_id
    WHERE pp.active AND p.status = 'active' AND p.opt_searchable
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.blade_provider_visible(p_provider uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
SELECT EXISTS(SELECT 1 FROM public.blade_providers WHERE id=p_provider AND status='active' AND opt_searchable); $function$;

DO $v$
BEGIN
  IF md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) <> '8c6beeb520c2f72192aa803abf4f3f77'
     OR md5(pg_get_functiondef('public.blade_provider_visible(uuid)'::regprocedure)) <> 'ae69f8ca1c7d006cbb620d432934651c' THEN
    RAISE EXCEPTION 'Retour arrière annulé : les définitions restaurées ne correspondent pas aux originales';
  END IF;
END $v$;

-- 2. Nouvelles fonctions (aucune donnée).
DROP FUNCTION public.blade_my_profile_checklist();
DROP FUNCTION public.blade_review_form(uuid);
DROP FUNCTION public.blade_review_submit(uuid, int, text);
DROP FUNCTION public.blade_public_reviews(uuid);
DROP FUNCTION public.blade_profile_checklist(uuid);

-- 3. La table est renommée, jamais supprimée.
DO $r$
DECLARE d text := to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD'); t text;
BEGIN
  t := 'blade_reviews_rollback_' || d;
  EXECUTE format('ALTER TABLE public.blade_reviews RENAME TO %I', t);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_reviews_pkey TO %I', t, 'blade_reviews_pkey_rb_' || d);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_reviews_booking_id_key TO %I', t, 'blade_reviews_booking_id_key_rb_' || d);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_reviews_token_key TO %I', t, 'blade_reviews_token_key_rb_' || d);
  EXECUTE format('ALTER INDEX public.blade_reviews_provider_submitted_idx RENAME TO %I', 'blade_reviews_provider_submitted_idx_rb_' || d);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  EXECUTE format('COMMENT ON TABLE public.%I IS %L', t,
    'Avis clients BLADE mis hors service par 01_avis_profil.rollback.sql (' || d || ') ; conservés, service_role seulement.');
END $r$;

COMMIT;
