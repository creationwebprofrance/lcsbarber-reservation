BEGIN;
-- Autoriser le masquage sans perdre l'adresse utilisée par blade-booking.
-- Avant le front, vérifier les deux empreintes et servir ces fichiers en LF.
-- Une page masquée reste consultable par RPC, mais plus par SELECT direct.
-- CREATE OR REPLACE conserve les droits des deux RPC existantes.
-- Contrôle préalable (zéro ligne attendue sur la base cible, définitions du dépôt).
-- SELECT 'RPC modifiée' WHERE md5(pg_get_functiondef('public.blade_save_page(jsonb)'::regprocedure)) IS DISTINCT FROM '9f593d6db15cd2c3a2c253e73af7da0d'
--      OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '617b578f36201a9a29c3fe15484ce969';
DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_save_page(jsonb)'::regprocedure)) IS DISTINCT FROM '9f593d6db15cd2c3a2c253e73af7da0d'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '617b578f36201a9a29c3fe15484ce969' THEN
    RAISE EXCEPTION 'Les fonctions de profil ont changé. Vérifier leurs définitions avant de continuer.';
  END IF;
END
$guard$;

ALTER TABLE public.blade_provider_pages
  ADD COLUMN IF NOT EXISTS salon_address_visible boolean NOT NULL DEFAULT true;

-- La politique permissive "Active provider pages are public" permettrait de contourner le filtre JSON.
CREATE POLICY "Blade hide private salon addresses" ON public.blade_provider_pages
  AS RESTRICTIVE FOR SELECT TO anon, authenticated USING (salon_address_visible);

-- Les deux éditeurs doivent pouvoir relire l'adresse sans la publier.
CREATE FUNCTION public.blade_my_salon_address(p_provider uuid)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $address$
BEGIN
  IF p_provider IS NULL OR p_provider IS DISTINCT FROM public.blade_my_provider_id() THEN
    RAISE EXCEPTION 'Accès réservé au propriétaire' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT salon_address FROM public.blade_provider_pages WHERE provider_id = p_provider);
END
$address$;
REVOKE ALL ON FUNCTION public.blade_my_salon_address(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_my_salon_address(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.blade_save_page(p_values jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := public.blade_my_provider_id(); out jsonb;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF jsonb_typeof(p_values) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Données invalides'; END IF;
  INSERT INTO public.blade_provider_pages(provider_id) VALUES (pid) ON CONFLICT (provider_id) DO NOTHING;
  -- Modèles Vitrine et Salon : plan Premium. Le modèle déjà enregistré reste accepté tel quel, pour que les autres champs s'enregistrent.
  IF p_values->>'layout' IN ('vitrine','salon')
     AND p_values->>'layout' IS DISTINCT FROM (SELECT layout FROM public.blade_provider_pages WHERE provider_id = pid)
     AND public.blade_effective_plan(pid) <> 'premium' THEN
    RAISE EXCEPTION 'Les modèles Vitrine et Salon sont inclus dans le plan Premium.';
  END IF;
  UPDATE public.blade_provider_pages SET
    accent_color = COALESCE(p_values->>'accent_color', accent_color),
    font_key = COALESCE(p_values->>'font_key', font_key),
    logo_path = CASE WHEN p_values ? 'logo_path' THEN p_values->>'logo_path' ELSE logo_path END,
    cover_path = CASE WHEN p_values ? 'cover_path' THEN p_values->>'cover_path' ELSE cover_path END,
    bio = CASE WHEN p_values ? 'bio' THEN p_values->>'bio' ELSE bio END,
    city = CASE WHEN p_values ? 'city' THEN p_values->>'city' ELSE city END,
    salon_address = CASE WHEN p_values ? 'salon_address' THEN p_values->>'salon_address' ELSE salon_address END,
    salon_address_visible = CASE WHEN p_values ? 'salon_address_visible' THEN COALESCE((p_values->>'salon_address_visible')::boolean, true) ELSE salon_address_visible END,
    instagram = CASE WHEN p_values ? 'instagram' THEN p_values->>'instagram' ELSE instagram END,
    tiktok = CASE WHEN p_values ? 'tiktok' THEN p_values->>'tiktok' ELSE tiktok END,
    welcome_message = CASE WHEN p_values ? 'welcome_message' THEN p_values->>'welcome_message' ELSE welcome_message END,
    booking_rules = CASE WHEN p_values ? 'booking_rules' THEN p_values->>'booking_rules' ELSE booking_rules END,
    sections = CASE WHEN jsonb_typeof(p_values->'sections') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p_values->'sections')) ELSE sections END,
    gallery_paths = CASE WHEN jsonb_typeof(p_values->'gallery_paths') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p_values->'gallery_paths')) ELSE gallery_paths END,
    booking_modes = COALESCE(p_values->>'booking_modes', booking_modes),
    step_order = COALESCE(p_values->>'step_order', step_order),
    layout = COALESCE(p_values->>'layout', layout),
    custom_questions = CASE WHEN p_values ? 'custom_questions' THEN p_values->'custom_questions' ELSE custom_questions END,
    widgets = CASE WHEN p_values ? 'widgets' THEN public.blade_clean_widgets(p_values->'widgets') ELSE widgets END,
    logo_style = CASE WHEN p_values ? 'logo_style' THEN public.blade_clean_logo_style(p_values->'logo_style') ELSE logo_style END
  WHERE provider_id = pid;
  SELECT to_jsonb(p) INTO out FROM public.blade_provider_pages p WHERE provider_id = pid;
  RETURN out;
END $function$;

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
COMMIT;
