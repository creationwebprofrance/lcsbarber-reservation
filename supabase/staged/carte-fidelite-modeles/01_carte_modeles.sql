-- Fidélité · modèle visuel (« design ») de la carte au choix du prestataire.
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur.
--
-- Pourquoi : chaque prestataire choisit l'apparence de sa carte de fidélité parmi
--   signature, ebene, creme, cuir, marbre, noyer, beton (liste identique à CARD_DESIGNS dans
--   src/blade/loyalty-templates-model.ts).
-- Ce que fait le fichier :
--   1. ajoute public.blade_loyalty_programs.design text NOT NULL DEFAULT 'signature', avec la
--      contrainte blade_loyalty_programs_design_check (additive ; les programmes existants prennent
--      'signature', donc leur carte ne change pas d'apparence).
--   2. blade_loyalty_save_program(jsonb) : reprise intégrale de la définition actuelle
--      (pg_get_functiondef du 2026-12-11), avec seulement : v_design := p_values->>'design' ;
--      refus d'une valeur hors liste (« Modèle de carte inconnu ») ; clé absente ou null : la valeur
--      enregistrée est conservée (ou 'signature' à la première insertion). SECURITY DEFINER,
--      search_path = public inchangés ; CREATE OR REPLACE conserve propriétaire et droits
--      (EXECUTE : postgres, authenticated, service_role ; pas anon, pas PUBLIC).
--   3. blade_loyalty_card_json(uuid, boolean) : reprise intégrale, avec seulement
--      'design', COALESCE(pr.design, 'signature') dans l'objet 'program'. Droits inchangés
--      (EXECUTE : postgres, service_role ; pas authenticated, pas anon, pas PUBLIC). Les RPC
--      blade_loyalty_issue_card, _find, _add, _redeem, _public_card et blade_my_loyalty_cards
--      passent par elle et renvoient donc design sans modification.
--   4. blade_loyalty_overview() n'est pas modifiée : elle renvoie to_jsonb(p), la clé design y
--      apparaît d'elle-même.
-- Risques :
--   - ALTER TABLE prend un court verrou exclusif sur blade_loyalty_programs (1 ligne au
--     2026-12-11 ; la contrainte CHECK est vérifiée sur cette ligne, instantané).
--   - design devient visible sur la carte publique (blade_loyalty_public_card, anon par le code
--     porteur) : c'est un choix d'apparence, sans donnée personnelle.
--   - blade-wallet (google_sync) et blade-notify (loyalty_card) lisent blade_loyalty_programs avec
--     une liste de colonnes explicite, sans design : rien ne casse, le design n'y est simplement pas
--     repris tant qu'on ne les modifie pas.
-- Contrôle préalable : doit renvoyer 0 ligne. Il vérifie que les colonnes design / design_retire
-- n'existent pas et que les trois fonctions sont exactement celles reprises ici (md5 du
-- 2026-12-11) ; sinon, ne pas appliquer et faire reprendre les définitions par Dédale.
--
--   SELECT 'colonne deja presente : ' || column_name AS probleme
--   FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'blade_loyalty_programs'
--     AND column_name IN ('design', 'design_retire')
--   UNION ALL
--   SELECT 'fonction modifiee depuis la preparation : ' || p.proname
--   FROM pg_proc p
--   WHERE p.pronamespace = 'public'::regnamespace
--     AND p.proname IN ('blade_loyalty_save_program', 'blade_loyalty_card_json', 'blade_loyalty_overview')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('94c7b831c78668f79eb89a1ce0770149',
--                                                '91a49b18f18814b888a28ddc4d851ccd',
--                                                'dfdd8dc83d68409731d06ed3e990efdc');
--
-- Retour arrière : 01_carte_modeles.rollback.sql

BEGIN;

ALTER TABLE public.blade_loyalty_programs
  ADD COLUMN IF NOT EXISTS design text NOT NULL DEFAULT 'signature'
    CONSTRAINT blade_loyalty_programs_design_check
    CHECK (design IN ('signature','ebene','creme','cuir','marbre','noyer','beton'));

CREATE OR REPLACE FUNCTION public.blade_loyalty_save_program(p_values jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := public.blade_my_provider_id(); r jsonb; ids text[] := ARRAY[]::text[];
  v_kind text := p_values->>'kind'; v_name text := trim(coalesce(p_values->>'name', '')); v_ppv text := p_values->>'points_per_visit'; v_ppe text := p_values->>'points_per_euro';
  v_rewards jsonb := COALESCE(p_values->'rewards', '[]'::jsonb); out jsonb;
  v_design text := p_values->>'design';
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('visits','euros') THEN RAISE EXCEPTION 'Choisis « par visite » ou « par euro dépensé »'; END IF;
  IF length(v_name) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'Nom de la carte invalide (2 à 60 caractères)'; END IF;
  IF coalesce(v_ppv, '') !~ '^[0-9]{1,3}$' OR v_ppv::int NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Points par visite : entre 1 et 100'; END IF;
  IF coalesce(v_ppe, '') !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' OR v_ppe::numeric <= 0 OR v_ppe::numeric > 100 THEN RAISE EXCEPTION 'Points par euro : entre 0,01 et 100'; END IF;
  IF v_design IS NOT NULL AND v_design NOT IN ('signature','ebene','creme','cuir','marbre','noyer','beton') THEN RAISE EXCEPTION 'Modèle de carte inconnu'; END IF;
  IF jsonb_typeof(v_rewards) IS DISTINCT FROM 'array' OR jsonb_array_length(v_rewards) > 8 THEN RAISE EXCEPTION '8 récompenses maximum'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(v_rewards) LOOP
    IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR coalesce(r->>'id', '') !~ '^[a-z0-9-]{1,40}$' OR (r->>'id') = ANY(ids) THEN RAISE EXCEPTION 'Récompense invalide'; END IF;
    ids := ids || (r->>'id');
    IF length(trim(coalesce(r->>'label', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Nom de récompense invalide (2 à 80 caractères)'; END IF;
    IF coalesce(r->>'points', '') !~ '^[0-9]{1,6}$' OR (r->>'points')::int < 1 THEN RAISE EXCEPTION 'Points de récompense invalides'; END IF;
  END LOOP;
  IF COALESCE((p_values->>'active')::boolean, false) AND jsonb_array_length(v_rewards) = 0 THEN RAISE EXCEPTION 'Ajoute au moins une récompense avant d’activer la carte'; END IF;
  INSERT INTO public.blade_loyalty_programs(provider_id, active, name, kind, points_per_visit, points_per_euro, rewards, design)
  VALUES (pid, COALESCE((p_values->>'active')::boolean, false), v_name, v_kind, v_ppv::int, v_ppe::numeric,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x->>'id', 'label', trim(x->>'label'), 'points', (x->>'points')::int) ORDER BY (x->>'points')::int), '[]'::jsonb) FROM jsonb_array_elements(v_rewards) x),
    COALESCE(v_design, 'signature'))
  ON CONFLICT (provider_id) DO UPDATE SET active = EXCLUDED.active, name = EXCLUDED.name, kind = EXCLUDED.kind, points_per_visit = EXCLUDED.points_per_visit,
    points_per_euro = EXCLUDED.points_per_euro, rewards = EXCLUDED.rewards, design = COALESCE(v_design, blade_loyalty_programs.design), updated_at = now();
  SELECT to_jsonb(p) INTO out FROM public.blade_loyalty_programs p WHERE provider_id = pid;
  RETURN out;
END $function$;

CREATE OR REPLACE FUNCTION public.blade_loyalty_card_json(p_card uuid, p_full boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT jsonb_build_object(
    'id', c.id, 'code', c.code, 'points', c.points, 'sent_at', c.sent_at, 'created_at', c.created_at, 'updated_at', c.updated_at,
    'client_name', CASE WHEN p_full THEN c.client_name ELSE split_part(c.client_name, ' ', 1) END,
    'client_email', CASE WHEN p_full THEN c.client_email ELSE NULL END,
    'provider_id', p.id, 'provider_name', COALESCE(p.display_name, 'Professionnel'),
    'accent_color', COALESCE(pg.accent_color, '#4B342B'), 'font_key', COALESCE(pg.font_key, 'classique'), 'logo_path', pg.logo_path,
    'program', jsonb_build_object('active', COALESCE(pr.active, false), 'name', COALESCE(pr.name, 'Carte fidélité'), 'kind', COALESCE(pr.kind, 'visits'),
      'points_per_visit', COALESCE(pr.points_per_visit, 1), 'points_per_euro', COALESCE(pr.points_per_euro, 1), 'rewards', COALESCE(pr.rewards, '[]'::jsonb),
      'design', COALESCE(pr.design, 'signature')),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', e.kind, 'delta', e.delta, 'label', e.label, 'created_at', e.created_at) ORDER BY e.created_at DESC)
      FROM (SELECT * FROM public.blade_loyalty_events WHERE card_id = c.id ORDER BY created_at DESC LIMIT 15) e), '[]'::jsonb))
  FROM public.blade_loyalty_cards c
  JOIN public.blade_providers p ON p.id = c.provider_id
  LEFT JOIN public.blade_provider_pages pg ON pg.provider_id = c.provider_id
  LEFT JOIN public.blade_loyalty_programs pr ON pr.provider_id = c.provider_id
  WHERE c.id = p_card
$function$;

COMMIT;
