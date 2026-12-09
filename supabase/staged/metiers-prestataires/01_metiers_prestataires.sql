-- Métiers des prestataires (barber, coiffure, locks) : chaque prestataire déclare un ou plusieurs
-- métiers pour que les onglets Barbers / Coiffeuses / Lockticien(ne)s de la recherche client filtrent
-- vraiment (src/blade/trades-model.ts, client.tsx, become-provider.tsx, profile-form.tsx).
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur, AVANT de pousser le
-- front qui appelle blade_set_my_trades (sinon l'enregistrement des métiers échoue ; l'inscription
-- ignore déjà l'erreur, et la lecture d'une clé 'trades' absente est sans effet).
--
-- Ce que fait la migration (additive) :
--   1. Colonne public.blade_providers.trades text[] NOT NULL DEFAULT '{}', contrainte
--      blade_providers_trades_check : trades <@ ARRAY['barber','coiffure','locks'] ET cardinality <= 3
--      (un élément NULL est refusé : il n'est contenu dans aucun tableau). Les lignes existantes prennent '{}'.
--   2. Donnée : le prestataire LCS Barber (public.blade_lcs_provider_id()) reçoit trades = '{barber}' s'il
--      est vide (1 ligne, vérifiée). Aucune autre ligne modifiée. Ancienne valeur : '{}' (colonne neuve),
--      donc pas de table de trace ; le retour arrière renomme la colonne et garde la valeur.
--   3. RPC public.blade_set_my_trades(p_trades text[]) -> text[] (SECURITY DEFINER, search_path public) :
--      prestataire = ligne blade_providers où user_id = auth.uid(), TOUT statut (pending compris, pour
--      l'appel juste après blade_register_provider) ; aucun → 'Provider access denied' (42501).
--      Valeurs dédoublonnées et triées ; NULL, vide, tableau à plusieurs dimensions, élément NULL ou hors barber/coiffure/locks →
--      'Invalid trades' (22023). Ne modifie que la colonne trades de SA ligne ; renvoie la valeur enregistrée.
--      EXECUTE authenticated seulement (REVOKE PUBLIC, anon, service_role).
--   4. blade_my_provider : 'trades' dans l'objet provider.
--   5. blade_public_page : 'trades' au premier niveau (tableau, [] possible) ; le reste inchangé
--      (layout_locked, catégories, avis, horaires).
--   6. blade_public_providers : 'trades' dans chaque objet (jointure blade_providers p existante) ; le reste
--      inchangé (dont la condition blade_profile_checklist(...)->>'complete').
--   Les fonctions 4 à 6 sont reprises de pg_get_functiondef (2026-12-09) avec seulement ces lignes changées ;
--   CREATE OR REPLACE conserve propriétaire et droits (my_provider : authenticated, service_role ;
--   public_page : PUBLIC, anon, authenticated, service_role ; public_providers : anon, authenticated,
--   service_role).
--
-- Effets / données publiées : les métiers deviennent publics (page publique et recherche), comme le nom
-- et la ville : aucune donnée personnelle. Les autres colonnes de blade_providers restent privées.
--
-- Risques :
--   - Verrou bref ACCESS EXCLUSIVE sur blade_providers (ajout de colonne à défaut constant, sans réécriture ;
--     contrôle de la contrainte sur 2 lignes) ; lock_timeout 5 s.
--   - Un prestataire existant autre que LCS garde '{}' : il n'apparaît dans aucun onglet de métier tant
--     qu'il n'a pas choisi ses métiers (le front doit traiter '{}' : onglet « Tous » seulement).
--
-- Contrôle préalable : doit renvoyer 0 ligne (sinon, ne pas appliquer et faire reprendre par Dédale).
--   SELECT 'colonne deja presente : blade_providers.' || column_name FROM information_schema.columns
--     WHERE table_schema = 'public' AND table_name = 'blade_providers' AND column_name IN ('trades', 'trades_retire')
--   UNION ALL SELECT 'fonction existe deja : ' || proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--     AND proname = 'blade_set_my_trades'
--   UNION ALL SELECT 'fonction modifiee depuis la preparation : ' || p.proname FROM pg_proc p
--     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('blade_my_provider', 'blade_public_page', 'blade_public_providers')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('d9b8002358c18216a5ba9271da20c7d3', '24b6f93dce57534dd7065c85f383bf4c', '2a121098b938a0ca5e1eea51deec4331')
--   UNION ALL SELECT 'fonction attendue absente : ' || f FROM unnest(ARRAY['public.blade_my_provider()', 'public.blade_public_page(uuid)',
--     'public.blade_public_providers()', 'public.blade_lcs_provider_id()']) f WHERE to_regprocedure(f) IS NULL
--   UNION ALL SELECT 'prestataire LCS introuvable' WHERE public.blade_lcs_provider_id() IS NULL;
-- La même garde est rejouée en tête de la transaction.
--
-- Application : env -u SUPABASE_ACCESS_TOKEN node scripts/supabase-sql.mjs supabase/staged/metiers-prestataires/01_metiers_prestataires.sql
-- Retour arrière : 01_metiers_prestataires.rollback.sql (restaure les 3 fonctions, supprime la RPC, renomme
-- la colonne trades_retire ; la migration refuse ensuite de repartir tant que trades_retire existe).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_providers'
      AND column_name IN ('trades', 'trades_retire')) THEN
    RAISE EXCEPTION 'Migration annulée : blade_providers.trades ou trades_retire existe déjà';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'blade_set_my_trades') THEN
    RAISE EXCEPTION 'Migration annulée : blade_set_my_trades existe déjà';
  END IF;
  IF to_regprocedure('public.blade_lcs_provider_id()') IS NULL THEN
    RAISE EXCEPTION 'Migration annulée : blade_lcs_provider_id() absente';
  END IF;
  IF public.blade_lcs_provider_id() IS NULL THEN
    RAISE EXCEPTION 'Migration annulée : prestataire LCS introuvable';
  END IF;
  IF (SELECT md5(pg_get_functiondef('public.blade_my_provider()'::regprocedure))) IS DISTINCT FROM 'd9b8002358c18216a5ba9271da20c7d3'
     OR (SELECT md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure))) IS DISTINCT FROM '24b6f93dce57534dd7065c85f383bf4c'
     OR (SELECT md5(pg_get_functiondef('public.blade_public_providers()'::regprocedure))) IS DISTINCT FROM '2a121098b938a0ca5e1eea51deec4331' THEN
    RAISE EXCEPTION 'Migration annulée : blade_my_provider, blade_public_page ou blade_public_providers a changé depuis la préparation';
  END IF;
END $g$;

-- 1. Colonne des métiers.
ALTER TABLE public.blade_providers
  ADD COLUMN trades text[] NOT NULL DEFAULT '{}'::text[]
  CONSTRAINT blade_providers_trades_check CHECK (trades <@ ARRAY['barber','coiffure','locks']::text[] AND cardinality(trades) <= 3);
COMMENT ON COLUMN public.blade_providers.trades IS 'Métiers déclarés (barber, coiffure, locks), publics (blade_public_page, blade_public_providers). Écrits seulement par blade_set_my_trades.';

-- 2. LCS Barber : barber (seulement si vide ; colonne neuve, donc ancienne valeur '{}').
DO $d$
DECLARE n int;
BEGIN
  UPDATE public.blade_providers SET trades = '{barber}'::text[]
   WHERE id = public.blade_lcs_provider_id() AND trades = '{}'::text[];
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Migration annulée : % ligne(s) LCS mise(s) à jour au lieu de 1', n; END IF;
END $d$;

-- 3. RPC d'écriture des métiers (sa propre ligne seulement).
CREATE FUNCTION public.blade_set_my_trades(p_trades text[])
 RETURNS text[]
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid; v text[];
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Provider access denied' USING ERRCODE = '42501'; END IF;
  -- Tout statut (pending compris) : l'inscription l'appelle juste après blade_register_provider.
  SELECT id INTO pid FROM public.blade_providers WHERE user_id = auth.uid();
  IF pid IS NULL THEN RAISE EXCEPTION 'Provider access denied' USING ERRCODE = '42501'; END IF;
  IF p_trades IS NULL OR array_ndims(p_trades) > 1 OR EXISTS (SELECT 1 FROM unnest(p_trades) AS x WHERE x IS NULL) THEN
    RAISE EXCEPTION 'Invalid trades' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), '{}'::text[]) INTO v FROM unnest(p_trades) AS x;
  IF cardinality(v) = 0 OR NOT (v <@ ARRAY['barber','coiffure','locks']::text[]) THEN
    RAISE EXCEPTION 'Invalid trades' USING ERRCODE = '22023';
  END IF;
  UPDATE public.blade_providers SET trades = v WHERE id = pid RETURNING trades INTO v;
  RETURN v;
END $function$;

REVOKE ALL ON FUNCTION public.blade_set_my_trades(text[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.blade_set_my_trades(text[]) TO authenticated;

-- 4. blade_my_provider : reprise de pg_get_functiondef (md5 d9b8002358c18216a5ba9271da20c7d3) ;
--    changement : 'trades' ajouté à la fin de l'objet provider.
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
    'instagram', r.instagram, 'snapchat', r.snapchat, 'tiktok', r.tiktok,
    -- Métiers déclarés (barber, coiffure, locks), modifiés seulement par blade_set_my_trades.
    'trades', r.trades) END);
END $function$;

-- 5. blade_public_page : reprise de pg_get_functiondef (md5 24b6f93dce57534dd7065c85f383bf4c) ;
--    changements : trades lu avec display_name, clé 'trades' après 'layout_locked'.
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
  SELECT to_jsonb(p) - 'provider_id' INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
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

-- 6. blade_public_providers : reprise de pg_get_functiondef (md5 2a121098b938a0ca5e1eea51deec4331) ;
--    changement : 'trades' (p.trades) ajouté à la fin de chaque objet.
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

COMMIT;
