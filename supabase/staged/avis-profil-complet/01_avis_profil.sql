-- Avis clients BLADE + profil complet obligatoire pour apparaître publiquement.
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur.
--
-- Pourquoi :
--   1. Les clients BLADE peuvent laisser un avis sur un rendez-vous, par un lien à jeton envoyé après
--      la prestation. Nouvelle table public.blade_reviews ; la table historique public.reviews (LCS)
--      n'est pas touchée.
--   2. Un pro n'apparaît dans la recherche (blade_public_providers) et n'est « visible »
--      (blade_provider_visible, utilisée par les politiques de blade_public_profiles) que si son profil
--      est complet : logo ou photo, présentation + ville/zone, au moins une prestation active à prix > 0,
--      au moins 5 photos de galerie. Le superadmin (LCS Barber) est exempté.
--
-- Ce que fait la migration :
--   1. Table public.blade_reviews (id, provider_id, booking_id UNIQUE, client_name, client_email privé,
--      token UNIQUE, requested_at, rating 1-5 nullable, comment <= 1000 nullable, submitted_at, created_at).
--      FK ON DELETE CASCADE vers blade_providers et bookings. Index (provider_id, submitted_at).
--      RLS activée et AUCUNE politique (demande explicite du propriétaire) : anon et authenticated n'ont
--      aucun droit (REVOKE ALL, les droits par défaut de Supabase sont retirés) ; seul service_role
--      lit et écrit directement. Les lignes sont créées par service_role (fonction edge à écrire, hors
--      de ce fichier) ; les clients n'y accèdent que par les RPC ci-dessous.
--      ÉCART À LA RÈGLE « politique RESTRICTIVE Blade scoped » : volontaire (demande « aucune
--      politique ») ; sans politique PERMISSIVE ni droit, authenticated ne voit et n'écrit rien.
--   2. public.blade_review_form(p_token uuid) -> jsonb (anon, authenticated) : {ok, provider_name,
--      appointment_date, service_name, submitted} ; {ok:false} si jeton inconnu ou demandé il y a plus
--      de 60 jours. Ni e-mail ni nom du client.
--   3. public.blade_review_submit(p_token uuid, p_rating int, p_comment text) -> jsonb (anon,
--      authenticated) : refuse note hors 1-5 (reason 'rating'), commentaire > 1000 après trim
--      (reason 'comment'), jeton inconnu/expiré (reason 'invalid'), avis déjà envoyé (reason 'already').
--      Écriture atomique : UPDATE … WHERE token = … AND submitted_at IS NULL AND requested_at récent.
--      Renvoie {ok:true, provider_name}.
--   4. public.blade_public_reviews(p_provider uuid) -> jsonb (anon, authenticated) : NULL sauf si
--      blade_provider_visible(p_provider) ou si l'appelant est le propriétaire du pro ; sinon
--      {reviews: 50 derniers avis envoyés [{first_name, rating, comment, submitted_at}], count, average}
--      sur tous les avis envoyés. first_name = premier mot de client_name.
--   5. public.blade_profile_checklist(p_provider uuid) -> jsonb (STABLE, SECURITY DEFINER) :
--      {logo, presentation, services, gallery, gallery_count, exempt, complete} ; NULL si le pro
--      n'existe pas. EXECUTE service_role seulement (usage interne, pas anon ni authenticated).
--   6. public.blade_my_profile_checklist() -> jsonb (authenticated) : checklist du pro de auth.uid()
--      (quel que soit son statut), NULL si l'utilisateur n'est pas un pro.
--   7. blade_public_providers() et blade_provider_visible(uuid) : reprise intégrale de pg_get_functiondef
--      (2026-11-30), avec UNE condition ajoutée : AND (public.blade_profile_checklist(…)->>'complete')::boolean.
--      CREATE OR REPLACE conserve propriétaire et EXECUTE (anon, authenticated, service_role).
--   Aucune donnée existante n'est modifiée.
--
-- Effets :
--   - Les pros au profil incomplet disparaissent de la recherche, et leur ligne de blade_public_profiles
--     n'est plus lisible par anon (politique « Public visible profile ») ni par les autres comptes
--     (« Visible profile or owner » : le propriétaire la lit toujours). Leur page publique par lien
--     direct (blade_public_page) reste accessible : elle ne dépend pas de blade_provider_visible.
--   - blade_profile_checklist est évaluée pour chaque ligne lue par ces politiques et la recherche
--     (quelques requêtes indexées par pro).
--
-- Risques :
--   - Verrous brefs : CREATE TABLE avec FK (blade_providers, bookings) ; lock_timeout 5 s.
--   - Les commentaires d'avis sont publics (sans modération) : prévoir un moyen de masquer un avis.
--
-- Contrôle préalable : doit renvoyer 0 ligne (sinon, ne pas appliquer et faire reprendre par Dédale).
--   SELECT 'table existe deja : ' || t FROM unnest(ARRAY['public.blade_reviews']) t WHERE to_regclass(t) IS NOT NULL
--   UNION ALL SELECT 'fonction existe deja : ' || proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--     AND proname IN ('blade_review_form', 'blade_review_submit', 'blade_public_reviews', 'blade_profile_checklist', 'blade_my_profile_checklist')
--   UNION ALL SELECT 'fonction modifiee depuis la preparation : ' || p.proname FROM pg_proc p
--     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('blade_public_providers', 'blade_provider_visible')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('8c6beeb520c2f72192aa803abf4f3f77', 'ae69f8ca1c7d006cbb620d432934651c')
--   UNION ALL SELECT 'objet attendu absent : ' || t FROM unnest(ARRAY['public.blade_providers', 'public.bookings', 'public.services',
--     'public.blade_provider_pages', 'public.blade_public_profiles', 'public.user_roles']) t WHERE to_regclass(t) IS NULL;
-- La même garde est rejouée en tête de la transaction.
--
-- Retour arrière : 01_avis_profil.rollback.sql (restaure les deux fonctions d'origine, supprime les
-- nouvelles fonctions et RENOMME la table, sans supprimer de données).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regclass('public.blade_reviews') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration annulée : public.blade_reviews existe déjà';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('blade_review_form', 'blade_review_submit', 'blade_public_reviews', 'blade_profile_checklist', 'blade_my_profile_checklist')) THEN
    RAISE EXCEPTION 'Migration annulée : une des nouvelles fonctions existe déjà';
  END IF;
  IF (SELECT md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure))) IS DISTINCT FROM '8c6beeb520c2f72192aa803abf4f3f77'
     OR (SELECT md5(pg_get_functiondef('public.blade_provider_visible(uuid)'::regprocedure))) IS DISTINCT FROM 'ae69f8ca1c7d006cbb620d432934651c' THEN
    RAISE EXCEPTION 'Migration annulée : blade_public_providers ou blade_provider_visible a changé depuis la préparation';
  END IF;
  IF to_regclass('public.bookings') IS NULL OR to_regclass('public.services') IS NULL
     OR to_regclass('public.blade_provider_pages') IS NULL OR to_regclass('public.blade_public_profiles') IS NULL
     OR to_regclass('public.user_roles') IS NULL THEN
    RAISE EXCEPTION 'Migration annulée : table attendue absente';
  END IF;
END $g$;

-- 1. Avis clients BLADE.
CREATE TABLE public.blade_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  booking_id uuid NOT NULL UNIQUE REFERENCES public.bookings(id) ON DELETE CASCADE,
  client_name text NOT NULL,
  client_email text NOT NULL,
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  requested_at timestamptz NOT NULL DEFAULT now(),
  rating smallint NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NULL CHECK (char_length(comment) <= 1000),
  submitted_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX blade_reviews_provider_submitted_idx ON public.blade_reviews (provider_id, submitted_at);
COMMENT ON TABLE public.blade_reviews IS 'Avis clients BLADE (un par réservation). Écrit par service_role (demande) et blade_review_submit (envoi par jeton) ; lu publiquement seulement via blade_public_reviews (prénom, note, commentaire). client_email est privé.';
COMMENT ON COLUMN public.blade_reviews.token IS 'Jeton du lien d''avis (lien porteur, valable 60 jours après requested_at).';

ALTER TABLE public.blade_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_reviews FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blade_reviews TO service_role;

-- 2. Checklist de profil (usage interne).
CREATE FUNCTION public.blade_profile_checklist(p_provider uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE v_user uuid; v_logo boolean; v_pres boolean; v_services boolean; v_gallery int; v_exempt boolean;
BEGIN
  SELECT user_id INTO v_user FROM public.blade_providers WHERE id = p_provider;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT COALESCE(NULLIF(trim(pg.logo_path), ''), NULLIF(trim(pp.photo_path), '')) IS NOT NULL,
         NULLIF(trim(pg.bio), '') IS NOT NULL
           AND COALESCE(NULLIF(trim(pg.city), ''), NULLIF(trim(pp.city), ''), NULLIF(trim(pp.zone), '')) IS NOT NULL,
         COALESCE(cardinality(pg.gallery_paths), 0)
    INTO v_logo, v_pres, v_gallery
    FROM (SELECT 1) one
    LEFT JOIN public.blade_provider_pages pg ON pg.provider_id = p_provider
    LEFT JOIN public.blade_public_profiles pp ON pp.provider_id = p_provider;
  v_services := EXISTS (SELECT 1 FROM public.services s WHERE s.provider_id = p_provider AND s.is_active AND s.price > 0);
  v_exempt := EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_user AND ur.role = 'superadmin'::public.app_role);
  RETURN jsonb_build_object(
    'logo', v_logo, 'presentation', v_pres, 'services', v_services,
    'gallery', v_gallery >= 5, 'gallery_count', v_gallery, 'exempt', v_exempt,
    'complete', v_exempt OR (v_logo AND v_pres AND v_services AND v_gallery >= 5));
END $function$;
COMMENT ON FUNCTION public.blade_profile_checklist(uuid) IS 'Profil complet (logo, présentation + ville/zone, prestation à prix > 0, 5 photos) ; superadmin exempté. Usage interne : blade_provider_visible, blade_public_providers, blade_my_profile_checklist.';
REVOKE ALL ON FUNCTION public.blade_profile_checklist(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_profile_checklist(uuid) TO service_role;

CREATE FUNCTION public.blade_my_profile_checklist()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
  SELECT public.blade_profile_checklist(p.id) FROM public.blade_providers p WHERE p.user_id = auth.uid()
$function$;
COMMENT ON FUNCTION public.blade_my_profile_checklist() IS 'Checklist de profil du pro connecté (NULL si l''utilisateur n''est pas un pro).';
REVOKE ALL ON FUNCTION public.blade_my_profile_checklist() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_my_profile_checklist() TO authenticated, service_role;

-- 3. Formulaire d'avis par jeton.
CREATE FUNCTION public.blade_review_form(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE r record;
BEGIN
  IF p_token IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  SELECT rv.submitted_at, b.appointment_date, s.name AS service_name, p.display_name
    INTO r
    FROM public.blade_reviews rv
    JOIN public.blade_providers p ON p.id = rv.provider_id
    JOIN public.bookings b ON b.id = rv.booking_id
    LEFT JOIN public.services s ON s.id = b.service_id
   WHERE rv.token = p_token AND rv.requested_at >= now() - interval '60 days';
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false); END IF;
  -- Ni e-mail ni nom du client.
  RETURN jsonb_build_object('ok', true, 'provider_name', COALESCE(r.display_name, 'Professionnel'),
    'appointment_date', r.appointment_date, 'service_name', r.service_name, 'submitted', r.submitted_at IS NOT NULL);
END $function$;
COMMENT ON FUNCTION public.blade_review_form(uuid) IS 'Lien d''avis : infos publiques du rendez-vous pour le jeton (valable 60 jours). Jamais l''e-mail ni le nom du client.';
REVOKE ALL ON FUNCTION public.blade_review_form(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blade_review_form(uuid) TO anon, authenticated, service_role;

-- 4. Envoi de l'avis par jeton (une seule fois).
CREATE FUNCTION public.blade_review_submit(p_token uuid, p_rating int, p_comment text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE v_comment text := NULLIF(trim(p_comment), ''); v_provider uuid; v_submitted timestamptz; v_found boolean; v_name text;
BEGIN
  IF p_token IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'invalid'); END IF;
  IF p_rating IS NULL OR p_rating NOT BETWEEN 1 AND 5 THEN RETURN jsonb_build_object('ok', false, 'reason', 'rating'); END IF;
  IF char_length(v_comment) > 1000 THEN RETURN jsonb_build_object('ok', false, 'reason', 'comment'); END IF;
  UPDATE public.blade_reviews
     SET rating = p_rating::smallint, comment = v_comment, submitted_at = now()
   WHERE token = p_token AND submitted_at IS NULL AND requested_at >= now() - interval '60 days'
  RETURNING provider_id INTO v_provider;
  IF v_provider IS NULL THEN
    SELECT true, submitted_at INTO v_found, v_submitted FROM public.blade_reviews
     WHERE token = p_token AND requested_at >= now() - interval '60 days';
    IF v_found AND v_submitted IS NOT NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'already'); END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid');
  END IF;
  SELECT display_name INTO v_name FROM public.blade_providers WHERE id = v_provider;
  RETURN jsonb_build_object('ok', true, 'provider_name', COALESCE(v_name, 'Professionnel'));
END $function$;
COMMENT ON FUNCTION public.blade_review_submit(uuid, int, text) IS 'Lien d''avis : enregistre note et commentaire une seule fois (UPDATE atomique sur submitted_at IS NULL).';
REVOKE ALL ON FUNCTION public.blade_review_submit(uuid, int, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blade_review_submit(uuid, int, text) TO anon, authenticated, service_role;

-- 5. Avis publics d'un pro.
CREATE FUNCTION public.blade_public_reviews(p_provider uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
BEGIN
  IF p_provider IS NULL THEN RETURN NULL; END IF;
  IF NOT (public.blade_provider_visible(p_provider)
          OR EXISTS (SELECT 1 FROM public.blade_providers p WHERE p.id = p_provider AND p.user_id = auth.uid())) THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'reviews', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'first_name', COALESCE(NULLIF((regexp_split_to_array(trim(t.client_name), '\s+'))[1], ''), 'Client'),
        'rating', t.rating, 'comment', t.comment, 'submitted_at', t.submitted_at) ORDER BY t.submitted_at DESC, t.id)
      FROM (SELECT rv.id, rv.client_name, rv.rating, rv.comment, rv.submitted_at FROM public.blade_reviews rv
             WHERE rv.provider_id = p_provider AND rv.submitted_at IS NOT NULL
             ORDER BY rv.submitted_at DESC, rv.id LIMIT 50) t), '[]'::jsonb),
    'count', (SELECT count(*) FROM public.blade_reviews WHERE provider_id = p_provider AND submitted_at IS NOT NULL),
    'average', (SELECT round(avg(rating)::numeric, 2) FROM public.blade_reviews WHERE provider_id = p_provider AND submitted_at IS NOT NULL));
END $function$;
COMMENT ON FUNCTION public.blade_public_reviews(uuid) IS 'Avis envoyés d''un pro visible (ou du pro appelant) : 50 derniers {first_name, rating, comment, submitted_at}, count, average. Jamais l''e-mail ni le nom complet.';
REVOKE ALL ON FUNCTION public.blade_public_reviews(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blade_public_reviews(uuid) TO anon, authenticated, service_role;

-- 6. Recherche et visibilité : profil complet exigé (définitions du 2026-11-30, une condition ajoutée).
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
    WHERE pp.active AND p.status = 'active' AND p.opt_searchable AND (public.blade_profile_checklist(p.id)->>'complete')::boolean
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.blade_provider_visible(p_provider uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
SELECT EXISTS(SELECT 1 FROM public.blade_providers WHERE id=p_provider AND status='active' AND opt_searchable AND (public.blade_profile_checklist(p_provider)->>'complete')::boolean); $function$;

COMMIT;
