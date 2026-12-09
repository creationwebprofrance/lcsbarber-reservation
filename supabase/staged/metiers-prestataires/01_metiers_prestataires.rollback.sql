-- Retour arrière de 01_metiers_prestataires.sql.
-- NON APPLIQUÉ. À lancer seulement avec l'accord de l'utilisateur, APRÈS avoir retiré du site tout appel à
-- blade_set_my_trades (sinon l'inscription et le profil échouent à enregistrer les métiers) ; le front peut
-- garder la lecture de la clé 'trades', qui disparaît simplement (les onglets ne filtrent plus).
--
-- Ce que fait le fichier :
--   1. Remet blade_my_provider(), blade_public_page(uuid) et blade_public_providers() EXACTEMENT telles
--      qu'avant (pg_get_functiondef du 2026-12-09, md5 d9b8002358c18216a5ba9271da20c7d3, 24b6f93dce57534dd7065c85f383bf4c,
--      2a121098b938a0ca5e1eea51deec4331, vérifiés dans la transaction). CREATE OR REPLACE conserve propriétaire et droits.
--   2. Supprime la RPC blade_set_my_trades(text[]) (aucune donnée).
--   3. NE SUPPRIME PAS la colonne : blade_providers.trades est RENOMMÉE trades_retire (contrainte renommée
--      blade_providers_trades_retire_check, défaut '{}' conservé) ; les métiers déclarés, dont '{barber}' de
--      LCS, restent récupérables mais ne sont plus lus ni écrits. Un DROP COLUMN définitif reste une
--      décision séparée de l'utilisateur. La migration refuse ensuite de repartir tant que trades_retire existe.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'colonne absente : blade_providers.trades' WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns
--     WHERE table_schema = 'public' AND table_name = 'blade_providers' AND column_name = 'trades')
--   UNION ALL SELECT 'colonne blade_providers.trades_retire existe deja' WHERE EXISTS (SELECT 1 FROM information_schema.columns
--     WHERE table_schema = 'public' AND table_name = 'blade_providers' AND column_name = 'trades_retire')
--   UNION ALL SELECT 'fonction absente : blade_set_my_trades(text[])' WHERE to_regprocedure('public.blade_set_my_trades(text[])') IS NULL
--   UNION ALL SELECT 'fonction modifiee depuis la migration : ' || p.proname FROM pg_proc p
--     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('blade_my_provider', 'blade_public_page', 'blade_public_providers')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('49eddc8b9fa4f7abb2d28f89cac88901', '617b578f36201a9a29c3fe15484ce969', '7e20d6523f566704187adae73f469278');
-- La même garde est rejouée en tête de la transaction.
--
-- Commande : env -u SUPABASE_ACCESS_TOKEN node scripts/supabase-sql.mjs supabase/staged/metiers-prestataires/01_metiers_prestataires.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_providers' AND column_name = 'trades')
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_providers' AND column_name = 'trades_retire') THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_providers.trades absente ou trades_retire déjà présente';
  END IF;
  IF to_regprocedure('public.blade_set_my_trades(text[])') IS NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_set_my_trades(text[]) absente (migration non appliquée ou déjà annulée)';
  END IF;
  IF (SELECT md5(pg_get_functiondef('public.blade_my_provider()'::regprocedure))) IS DISTINCT FROM '49eddc8b9fa4f7abb2d28f89cac88901'
     OR (SELECT md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure))) IS DISTINCT FROM '617b578f36201a9a29c3fe15484ce969'
     OR (SELECT md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure))) IS DISTINCT FROM '7e20d6523f566704187adae73f469278' THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_my_provider, blade_public_page ou blade_public_providers a changé depuis la migration';
  END IF;
END $g$;

-- 1. Définitions d'origine (pg_get_functiondef du 2026-12-09, telles quelles).
CREATE OR REPLACE FUNCTION public.blade_my_provider()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE r public.blade_providers;
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('provider', NULL, 'is_superadmin', false); END IF;
  UPDATE public.blade_providers SET last_active_at=now()
   WHERE user_id=auth.uid() AND status='active' AND last_active_at < now() - interval '5 minutes';
  SELECT * INTO r FROM public.blade_providers WHERE user_id=auth.uid();
  RETURN jsonb_build_object('is_superadmin', public.is_superadmin(), 'provider', CASE WHEN r.id IS NULL THEN NULL ELSE jsonb_build_object(
    'id', r.id, 'status', r.status, 'display_name', r.display_name, 'email', r.email,
    'opt_payment_links', r.opt_payment_links, 'opt_auto_emails', r.opt_auto_emails, 'opt_searchable', r.opt_searchable,
    'revolut_url', r.revolut_url, 'stripe_link_url', r.stripe_link_url, 'created_at', r.created_at,
    -- Coordonnées d'inscription : relues seulement par le prestataire lui-même (auth.uid()).
    'first_name', r.first_name, 'last_name', r.last_name, 'phone', r.phone,
    'instagram', r.instagram, 'snapchat', r.snapchat, 'tiktok', r.tiktok) END);
END $function$;

CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := COALESCE(p_provider, public.blade_lcs_provider_id()); pr record; pg jsonb; is_lcs boolean; v_locked boolean;
BEGIN
  SELECT id, display_name INTO pr FROM public.blade_providers WHERE id = pid AND status = 'active';
  IF pr.id IS NULL THEN RETURN NULL; END IF;
  is_lcs := pid = public.blade_lcs_provider_id();
  SELECT to_jsonb(p) - 'provider_id' INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
  -- Vitrine et Salon : plan Premium. Sinon les visiteurs voient le modèle classique, sans réécrire la donnée ;
  -- le propriétaire garde la vraie valeur (son éditeur la renvoie telle quelle et ne l'efface pas).
  v_locked := COALESCE(pg->>'layout' IN ('vitrine','salon') AND public.blade_effective_plan(pid) <> 'premium', false);
  IF v_locked AND pid IS DISTINCT FROM public.blade_my_provider_id() THEN pg := jsonb_set(pg, '{layout}', '"classique"'); END IF;
  RETURN jsonb_build_object(
    'provider_id', pid, 'name', COALESCE(pr.display_name, 'Professionnel'), 'is_lcs', is_lcs, 'page', pg,
    'is_premium', public.blade_effective_plan(pid) = 'premium', 'layout_locked', v_locked,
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

DO $v$
BEGIN
  IF md5(pg_get_functiondef('public.blade_my_provider()'::regprocedure)) <> 'd9b8002358c18216a5ba9271da20c7d3'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) <> '24b6f93dce57534dd7065c85f383bf4c'
     OR md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure)) <> '2a121098b938a0ca5e1eea51deec4331' THEN
    RAISE EXCEPTION 'Retour arrière annulé : les définitions restaurées ne correspondent pas aux originales';
  END IF;
END $v$;

-- 2. RPC des métiers (aucune donnée).
DROP FUNCTION public.blade_set_my_trades(text[]);

-- 3. La colonne est renommée, jamais supprimée.
ALTER TABLE public.blade_providers RENAME COLUMN trades TO trades_retire;
ALTER TABLE public.blade_providers RENAME CONSTRAINT blade_providers_trades_check TO blade_providers_trades_retire_check;
COMMENT ON COLUMN public.blade_providers.trades_retire IS 'Anciens métiers déclarés, mis hors service par 01_metiers_prestataires.rollback.sql ; plus lus ni écrits.';

COMMIT;
