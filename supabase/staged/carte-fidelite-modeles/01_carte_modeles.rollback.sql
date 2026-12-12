-- Retour arrière de 01_carte_modeles.sql : remet blade_loyalty_save_program(jsonb) et
-- blade_loyalty_card_json(uuid, boolean) exactement telles qu'avant (définitions du 2026-12-11,
-- md5 94c7b831c78668f79eb89a1ce0770149 et 91a49b18f18814b888a28ddc4d851ccd), puis met la colonne
-- design hors service.
--
-- ATTENTION : les choix de modèle cessent de s'appliquer : toutes les cartes reviennent au design
-- Signature (src/blade/loyalty-templates-model.ts, designOf, renvoie 'signature' quand la clé manque).
-- Règle de Dédale (jamais de DROP COLUMN) : la colonne n'est PAS supprimée mais renommée
-- design_retire (et sa contrainte blade_loyalty_programs_design_retire_check, pour qu'une
-- réapplication de 01 puisse recréer blade_loyalty_programs_design_check) ; elle n'est plus lue ni
-- écrite par aucune fonction (son DEFAULT 'signature' remplit les nouvelles lignes), et les anciens
-- choix restent récupérables. Conséquence : blade_loyalty_overview et blade_loyalty_save_program
-- renverront aussi la clé « design_retire » (valeur sans donnée personnelle, ignorée par
-- l'interface). Une suppression définitive (DROP COLUMN, irréversible) est une décision séparée de
-- l'utilisateur, non préparée ici.
-- Les droits ne changent pas (CREATE OR REPLACE les conserve).
-- Ordre : retirer d'abord du front l'envoi de la clé design (sinon elle est simplement ignorée par
-- l'ancienne fonction : aucune erreur).

BEGIN;

CREATE OR REPLACE FUNCTION public.blade_loyalty_save_program(p_values jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := public.blade_my_provider_id(); r jsonb; ids text[] := ARRAY[]::text[];
  v_kind text := p_values->>'kind'; v_name text := trim(coalesce(p_values->>'name', '')); v_ppv text := p_values->>'points_per_visit'; v_ppe text := p_values->>'points_per_euro';
  v_rewards jsonb := COALESCE(p_values->'rewards', '[]'::jsonb); out jsonb;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('visits','euros') THEN RAISE EXCEPTION 'Choisis « par visite » ou « par euro dépensé »'; END IF;
  IF length(v_name) NOT BETWEEN 2 AND 60 THEN RAISE EXCEPTION 'Nom de la carte invalide (2 à 60 caractères)'; END IF;
  IF coalesce(v_ppv, '') !~ '^[0-9]{1,3}$' OR v_ppv::int NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION 'Points par visite : entre 1 et 100'; END IF;
  IF coalesce(v_ppe, '') !~ '^[0-9]{1,3}(\.[0-9]{1,2})?$' OR v_ppe::numeric <= 0 OR v_ppe::numeric > 100 THEN RAISE EXCEPTION 'Points par euro : entre 0,01 et 100'; END IF;
  IF jsonb_typeof(v_rewards) IS DISTINCT FROM 'array' OR jsonb_array_length(v_rewards) > 8 THEN RAISE EXCEPTION '8 récompenses maximum'; END IF;
  FOR r IN SELECT * FROM jsonb_array_elements(v_rewards) LOOP
    IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR coalesce(r->>'id', '') !~ '^[a-z0-9-]{1,40}$' OR (r->>'id') = ANY(ids) THEN RAISE EXCEPTION 'Récompense invalide'; END IF;
    ids := ids || (r->>'id');
    IF length(trim(coalesce(r->>'label', ''))) NOT BETWEEN 2 AND 80 THEN RAISE EXCEPTION 'Nom de récompense invalide (2 à 80 caractères)'; END IF;
    IF coalesce(r->>'points', '') !~ '^[0-9]{1,6}$' OR (r->>'points')::int < 1 THEN RAISE EXCEPTION 'Points de récompense invalides'; END IF;
  END LOOP;
  IF COALESCE((p_values->>'active')::boolean, false) AND jsonb_array_length(v_rewards) = 0 THEN RAISE EXCEPTION 'Ajoute au moins une récompense avant d’activer la carte'; END IF;
  INSERT INTO public.blade_loyalty_programs(provider_id, active, name, kind, points_per_visit, points_per_euro, rewards)
  VALUES (pid, COALESCE((p_values->>'active')::boolean, false), v_name, v_kind, v_ppv::int, v_ppe::numeric,
    (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x->>'id', 'label', trim(x->>'label'), 'points', (x->>'points')::int) ORDER BY (x->>'points')::int), '[]'::jsonb) FROM jsonb_array_elements(v_rewards) x))
  ON CONFLICT (provider_id) DO UPDATE SET active = EXCLUDED.active, name = EXCLUDED.name, kind = EXCLUDED.kind, points_per_visit = EXCLUDED.points_per_visit,
    points_per_euro = EXCLUDED.points_per_euro, rewards = EXCLUDED.rewards, updated_at = now();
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
      'points_per_visit', COALESCE(pr.points_per_visit, 1), 'points_per_euro', COALESCE(pr.points_per_euro, 1), 'rewards', COALESCE(pr.rewards, '[]'::jsonb)),
    'events', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', e.kind, 'delta', e.delta, 'label', e.label, 'created_at', e.created_at) ORDER BY e.created_at DESC)
      FROM (SELECT * FROM public.blade_loyalty_events WHERE card_id = c.id ORDER BY created_at DESC LIMIT 15) e), '[]'::jsonb))
  FROM public.blade_loyalty_cards c
  JOIN public.blade_providers p ON p.id = c.provider_id
  LEFT JOIN public.blade_provider_pages pg ON pg.provider_id = c.provider_id
  LEFT JOIN public.blade_loyalty_programs pr ON pr.provider_id = c.provider_id
  WHERE c.id = p_card
$function$;

ALTER TABLE public.blade_loyalty_programs RENAME CONSTRAINT blade_loyalty_programs_design_check TO blade_loyalty_programs_design_retire_check;
ALTER TABLE public.blade_loyalty_programs RENAME COLUMN design TO design_retire;

COMMIT;
