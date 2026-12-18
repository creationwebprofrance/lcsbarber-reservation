-- Carte et annuaire : tous les actifs qui ont accepté la recherche, même sans fiche historique.
-- Risque : visibilité accrue des profils en cours. Seuls les champs publics sont projetés.
-- La fiche conserve le masquage de l'adresse, les modèles Premium et l'aperçu du propriétaire.
-- Les droits communautaires (blade_provider_visible) et la checklist interne restent inchangés.
-- Brouillon non appliqué. Comparer les définitions et droits réels avant validation.
-- Sources : adresse-visible/01_adresse_visible.sql et metiers-prestataires/01_metiers_prestataires.sql.
-- Conserver les fins de ligne LF pour pg_get_functiondef. Contrôle préalable (zéro ligne attendue)
-- SELECT 'Définition inattendue' WHERE md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '2914334c6e06a311077ad21b4b775c78'
--      OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) IS DISTINCT FROM '7e20d6523f566704187adae73f469278';

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '2914334c6e06a311077ad21b4b775c78'
     OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) IS DISTINCT FROM '7e20d6523f566704187adae73f469278' THEN
    RAISE EXCEPTION 'Définitions inattendues, vérifier les RPC publiques avant toute modification';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.blade_public_providers()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
  -- Calculer une fois par prestataire le plan et la checklist (services = actif à prix > 0).
  WITH pros AS MATERIALIZED (
    SELECT p.id, p.display_name, p.trades, public.blade_effective_plan(p.id) = 'premium' AS premium,
           public.blade_profile_checklist(p.id) AS checklist
    FROM public.blade_providers p
    WHERE p.status = 'active' AND p.opt_searchable
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'provider_id', p.id, 'name', COALESCE(NULLIF(trim(p.display_name), ''), NULLIF(trim(pp.name), ''), 'Professionnel'),
    'city', COALESCE(NULLIF(trim(pg.city), ''), NULLIF(trim(pp.city), '')), 'zone', pp.zone,
    -- Comme allowedModes dans blade-booking-rules, sans page les deux modes sont possibles.
    'home', COALESCE(pg.booking_modes, 'both') IN ('both','deplacement'),
    'near', COALESCE(pg.booking_modes, 'both') IN ('both','domicile'),
    'photo_path', COALESCE(NULLIF(pg.logo_path, ''), pp.photo_path), 'logo_style', pg.logo_style,
    'latitude', pp.latitude, 'longitude', pp.longitude, 'trades', p.trades,
    'booking_path', pp.booking_path, 'is_premium', p.premium, 'is_lcs', p.id = public.blade_lcs_provider_id(),
    'complete', COALESCE((p.checklist->>'complete')::boolean, false),
    'bookable', COALESCE((p.checklist->>'services')::boolean, false)
  ) ORDER BY p.premium DESC, COALESCE(p.display_name, pp.name), p.id), '[]'::jsonb)
  FROM pros p
  LEFT JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
  LEFT JOIN public.blade_public_profiles pp ON pp.provider_id = p.id AND pp.active
$function$;

CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE pid uuid := COALESCE(p_provider, public.blade_lcs_provider_id()); pr record; pg jsonb; is_lcs boolean; v_locked boolean;
  is_owner boolean := pid IS NOT DISTINCT FROM public.blade_my_provider_id();
  checklist jsonb; is_complete boolean;
BEGIN
  SELECT id, display_name, trades INTO pr FROM public.blade_providers WHERE id = pid AND status = 'active'
    AND (opt_searchable OR is_owner);
  IF pr.id IS NULL THEN RETURN NULL; END IF;
  checklist := public.blade_profile_checklist(pid);
  is_complete := COALESCE((checklist->>'complete')::boolean, false);
  is_lcs := pid = public.blade_lcs_provider_id();
  SELECT CASE WHEN p.salon_address_visible THEN to_jsonb(p) - 'provider_id'
              ELSE to_jsonb(p) - 'provider_id' - 'salon_address' END INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
  -- Vitrine et Salon : plan Premium. Sinon les visiteurs voient le modèle classique, sans réécrire la donnée ;
  -- le propriétaire garde la vraie valeur (son éditeur la renvoie telle quelle et ne l'efface pas).
  v_locked := COALESCE(pg->>'layout' IN ('vitrine','salon') AND public.blade_effective_plan(pid) <> 'premium', false);
  IF v_locked AND pid IS DISTINCT FROM public.blade_my_provider_id() THEN pg := jsonb_set(pg, '{layout}', '"classique"'); END IF;
  RETURN jsonb_build_object(
    'provider_id', pid, 'name', COALESCE(pr.display_name, 'Professionnel'), 'is_lcs', is_lcs, 'page', pg,
    'is_premium', public.blade_effective_plan(pid) = 'premium', 'layout_locked', v_locked, 'trades', pr.trades,
    'complete', is_complete, 'bookable', COALESCE((checklist->>'services')::boolean, false),
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'duration_minutes', s.duration_minutes, 'category_id', s.category_id) ORDER BY s.price)
                 FROM public.services s WHERE s.provider_id = pid AND s.is_active AND (is_owner OR is_complete OR s.price > 0)), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.position, c.name)
                 FROM public.blade_service_categories c WHERE c.provider_id = pid
                 AND EXISTS (SELECT 1 FROM public.services s WHERE s.category_id = c.id AND s.provider_id = pid AND s.is_active AND (is_owner OR is_complete OR s.price > 0))), '[]'::jsonb),
    'reviews', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.created_at DESC) FROM (
                 SELECT r.created_at, jsonb_build_object('id', r.id, 'client_name', r.client_name, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at) AS x
                 FROM public.reviews r LEFT JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = pid OR (r.booking_id IS NULL AND is_lcs) ORDER BY r.created_at DESC LIMIT 30) t), '[]'::jsonb),
    'hours', CASE WHEN is_lcs THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('day_of_week', c.day_of_week, 'start_time', c.start_time, 'end_time', c.end_time, 'mode', c.mode) ORDER BY c.day_of_week, c.start_time)
                 FROM public.calendar_settings c WHERE c.is_available), '[]'::jsonb) ELSE '[]'::jsonb END);
END $function$;

REVOKE EXECUTE ON FUNCTION public.blade_public_providers(), public.blade_public_page(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_public_providers(), public.blade_public_page(uuid)
  TO anon, authenticated, service_role;

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97'
     OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) IS DISTINCT FROM '90f97acda07ddc021e5b0949d1ec79d3' THEN
    RAISE EXCEPTION 'Définitions finales inattendues (vérifier les fins de ligne LF)';
  END IF;
END
$check$;
COMMIT;
