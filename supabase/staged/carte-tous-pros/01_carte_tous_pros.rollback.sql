-- Retour arrière : rétablir les définitions de adresse-visible et metiers-prestataires.
-- Rétablit aussi l'ancien accès PUBLIC de blade_public_page et sa lecture des actifs hors recherche.
-- La recherche redevient limitée aux profils publics actifs et complets.
-- Conserver les fins de ligne LF pour pg_get_functiondef. Contrôle préalable (zéro ligne attendue)
-- SELECT 'Définition inattendue' WHERE md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97'
--      OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) IS DISTINCT FROM '90f97acda07ddc021e5b0949d1ec79d3';

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97'
     OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) IS DISTINCT FROM '90f97acda07ddc021e5b0949d1ec79d3' THEN
    RAISE EXCEPTION 'Définitions inattendues, vérifier les RPC publiques avant toute modification';
  END IF;
END
$guard$;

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
        'booking_path', pp.booking_path, 'is_premium', public.blade_effective_plan(pp.provider_id) = 'premium', 'trades', p.trades) AS x
    FROM public.blade_public_profiles pp JOIN public.blade_providers p ON p.id = pp.provider_id
    WHERE pp.active AND p.status = 'active' AND p.opt_searchable AND (public.blade_profile_checklist(p.id)->>'complete')::boolean
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := COALESCE(p_provider, public.blade_lcs_provider_id()); pr record; pg jsonb; is_lcs boolean; v_locked boolean;
BEGIN
  SELECT id, display_name, trades INTO pr FROM public.blade_providers WHERE id = pid AND status = 'active';
  IF pr.id IS NULL THEN RETURN NULL; END IF;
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
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'duration_minutes', s.duration_minutes, 'category_id', s.category_id) ORDER BY s.price)
                 FROM public.services s WHERE s.provider_id = pid AND s.is_active), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.position, c.name)
                 FROM public.blade_service_categories c WHERE c.provider_id = pid
                 AND EXISTS (SELECT 1 FROM public.services s WHERE s.category_id = c.id AND s.provider_id = pid AND s.is_active)), '[]'::jsonb),
    'reviews', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.created_at DESC) FROM (
                 SELECT r.created_at, jsonb_build_object('id', r.id, 'client_name', r.client_name, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at) AS x
                 FROM public.reviews r LEFT JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = pid OR (r.booking_id IS NULL AND is_lcs) ORDER BY r.created_at DESC LIMIT 30) t), '[]'::jsonb),
    'hours', CASE WHEN is_lcs THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('day_of_week', c.day_of_week, 'start_time', c.start_time, 'end_time', c.end_time, 'mode', c.mode) ORDER BY c.day_of_week, c.start_time)
                 FROM public.calendar_settings c WHERE c.is_available), '[]'::jsonb) ELSE '[]'::jsonb END);
END $function$;

REVOKE EXECUTE ON FUNCTION public.blade_public_providers(), public.blade_public_page(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_public_page(uuid) TO PUBLIC;
GRANT EXECUTE ON FUNCTION public.blade_public_providers(), public.blade_public_page(uuid)
  TO anon, authenticated, service_role;

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '2914334c6e06a311077ad21b4b775c78'
     OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) IS DISTINCT FROM '7e20d6523f566704187adae73f469278' THEN
    RAISE EXCEPTION 'Définitions finales inattendues (vérifier les fins de ligne LF)';
  END IF;
END
$check$;
COMMIT;
