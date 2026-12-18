-- Test autonome sur base de test seule, avec deux prestataires actifs et visibles.
-- Pour vérifier la vitrine limitée à 24, préparer une base avec moins de 23 autres médias.
-- Les sauvegardes et changements de schéma sont tous annulés en fin de transaction.
BEGIN;
CREATE TEMP TABLE original_functions ON COMMIT DROP AS
  SELECT oid, md5(pg_get_functiondef(oid)) AS hash, proacl FROM pg_proc
  WHERE oid IN ('public.blade_validate_page()'::regprocedure, 'public.blade_save_page(jsonb)'::regprocedure,
                'public.blade_public_showcase()'::regprocedure);

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_validate_page()'::regprocedure)) IS DISTINCT FROM 'b07954b2be7575fab7c4e4b0302d58f1'
     OR md5(pg_get_functiondef('public.blade_save_page(jsonb)'::regprocedure)) IS DISTINCT FROM '532f366344169df4078bc8cddb0d2d37'
     OR md5(pg_get_functiondef('public.blade_public_showcase()'::regprocedure)) IS DISTINCT FROM '624e204e2e7733f38a821dca1232b7e9'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97'
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.blade_provider_pages'::regclass AND attname IN ('gallery_media','gallery_media_retire') AND NOT attisdropped) THEN
    RAISE EXCEPTION 'État de la galerie inattendu. Vérifie les définitions et les fins de ligne LF.';
  END IF;
END
$guard$;

ALTER TABLE public.blade_provider_pages
  ADD COLUMN gallery_media jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE OR REPLACE FUNCTION public.blade_validate_page()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE q jsonb; o jsonb; s text; ids text[] := ARRAY[]::text[]; prefix text := NEW.provider_id::text || '/';
  media jsonb; clip_start numeric; clip_end numeric;
BEGIN
  IF NEW.accent_color !~ '^#[0-9A-Fa-f]{6}$' THEN RAISE EXCEPTION 'Couleur invalide'; END IF;
  IF NEW.font_key NOT IN ('classique','elegante','moderne','urbaine','douce') THEN RAISE EXCEPTION 'Police invalide'; END IF;
  IF NEW.booking_modes NOT IN ('both','domicile','deplacement') THEN RAISE EXCEPTION 'Lieux proposés invalides'; END IF;
  IF NEW.step_order NOT IN ('service','place','date') THEN RAISE EXCEPTION 'Ordre des étapes invalide'; END IF;
  IF NEW.layout NOT IN ('classique','agenda','vitrine','salon') THEN RAISE EXCEPTION 'Modèle de page invalide'; END IF;
  NEW.bio := NULLIF(trim(NEW.bio), ''); NEW.city := NULLIF(trim(NEW.city), ''); NEW.salon_address := NULLIF(trim(NEW.salon_address), '');
  NEW.instagram := NULLIF(trim(both '@ ' from coalesce(NEW.instagram, '')), ''); NEW.tiktok := NULLIF(trim(both '@ ' from coalesce(NEW.tiktok, '')), '');
  NEW.welcome_message := NULLIF(trim(NEW.welcome_message), ''); NEW.booking_rules := NULLIF(trim(NEW.booking_rules), '');
  NEW.logo_path := NULLIF(NEW.logo_path, ''); NEW.cover_path := NULLIF(NEW.cover_path, '');
  IF length(NEW.bio) > 1000 THEN RAISE EXCEPTION 'Présentation trop longue (1000 caractères max)'; END IF;
  IF length(NEW.city) > 80 THEN RAISE EXCEPTION 'Ville trop longue'; END IF;
  IF length(NEW.salon_address) > 200 THEN RAISE EXCEPTION 'Adresse trop longue'; END IF;
  IF length(NEW.welcome_message) > 600 THEN RAISE EXCEPTION 'Message d’accueil trop long (600 caractères max)'; END IF;
  IF length(NEW.booking_rules) > 1500 THEN RAISE EXCEPTION 'Conditions trop longues (1500 caractères max)'; END IF;
  IF NEW.instagram IS NOT NULL AND NEW.instagram !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'Nom Instagram invalide'; END IF;
  IF NEW.tiktok IS NOT NULL AND NEW.tiktok !~ '^[A-Za-z0-9._]{2,24}$' THEN RAISE EXCEPTION 'Nom TikTok invalide'; END IF;
  IF NEW.logo_path IS NOT NULL AND (left(NEW.logo_path, length(prefix)) <> prefix OR length(NEW.logo_path) > 200) THEN RAISE EXCEPTION 'Logo invalide'; END IF;
  IF NEW.cover_path IS NOT NULL AND (left(NEW.cover_path, length(prefix)) <> prefix OR length(NEW.cover_path) > 200) THEN RAISE EXCEPTION 'Couverture invalide'; END IF;
  IF cardinality(NEW.gallery_paths) > 12 THEN RAISE EXCEPTION 'Galerie limitée à 12 médias'; END IF;
  FOREACH s IN ARRAY NEW.gallery_paths LOOP
    IF s IS NULL OR left(s, length(prefix)) <> prefix OR length(s) > 200 THEN RAISE EXCEPTION 'Média de galerie invalide'; END IF;
  END LOOP;
  -- Les clés orphelines disparaissent aussi lors d'une sauvegarde partielle de gallery_paths.
  IF jsonb_typeof(NEW.gallery_media) IS DISTINCT FROM 'object' OR octet_length(NEW.gallery_media::text) > 16384 THEN
    RAISE EXCEPTION 'Réglages de galerie invalides ou trop volumineux (16 Ko max)' USING ERRCODE = '22023';
  END IF;
  SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb) INTO NEW.gallery_media
    FROM jsonb_each(NEW.gallery_media) WHERE key = ANY(NEW.gallery_paths);
  FOR media IN SELECT value FROM jsonb_each(NEW.gallery_media) LOOP
    IF jsonb_typeof(media) <> 'object' THEN
      RAISE EXCEPTION 'Réglage de média invalide' USING ERRCODE = '22023';
    END IF;
    IF media - ARRAY['start','end','muted','music'] <> '{}'::jsonb
       OR (media ? 'muted' AND jsonb_typeof(media->'muted') <> 'boolean')
       OR (media ? 'music' AND (jsonb_typeof(media->'music') <> 'string'
           OR (media->>'music') COLLATE "C" !~ '^[a-z0-9-]{1,40}$'))
       OR (media ? 'start' AND jsonb_typeof(media->'start') <> 'number')
       OR (media ? 'end' AND jsonb_typeof(media->'end') <> 'number') THEN
      RAISE EXCEPTION 'Réglage de média invalide' USING ERRCODE = '22023';
    END IF;
    clip_start := COALESCE((media->>'start')::numeric, 0);
    clip_end := COALESCE((media->>'end')::numeric, clip_start + 60);
    IF clip_start < 0 OR clip_end <= clip_start OR clip_end - clip_start > 60 THEN
      RAISE EXCEPTION 'Choisis un début positif ou nul et une fin après le début (60 s max)' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF cardinality(NEW.sections) > 5
     OR EXISTS(SELECT 1 FROM unnest(NEW.sections) x WHERE x IS NULL OR x NOT IN ('services','gallery','reviews','hours','map'))
     OR (SELECT count(DISTINCT x) FROM unnest(NEW.sections) x) <> cardinality(NEW.sections) THEN
    RAISE EXCEPTION 'Sections invalides';
  END IF;
  IF jsonb_typeof(NEW.custom_questions) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.custom_questions) > 5 THEN RAISE EXCEPTION '5 questions maximum'; END IF;
  FOR q IN SELECT * FROM jsonb_array_elements(NEW.custom_questions) LOOP
    IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR coalesce(q->>'id', '') !~ '^[a-z0-9-]{1,40}$' OR (q->>'id') = ANY(ids) THEN RAISE EXCEPTION 'Question invalide'; END IF;
    ids := ids || (q->>'id');
    IF length(trim(coalesce(q->>'label', ''))) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'Intitulé de question invalide (2 à 120 caractères)'; END IF;
    IF coalesce(q->>'type', '') NOT IN ('text','choice','yesno') THEN RAISE EXCEPTION 'Type de question invalide'; END IF;
    IF jsonb_typeof(q->'required') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Question invalide'; END IF;
    IF q->>'type' = 'choice' THEN
      IF jsonb_typeof(q->'options') IS DISTINCT FROM 'array' OR jsonb_array_length(q->'options') NOT BETWEEN 2 AND 8 THEN RAISE EXCEPTION 'Une question à choix doit proposer 2 à 8 réponses'; END IF;
      FOR o IN SELECT * FROM jsonb_array_elements(q->'options') LOOP
        IF jsonb_typeof(o) IS DISTINCT FROM 'string' OR length(trim(o #>> '{}')) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'Réponse proposée invalide (1 à 60 caractères)'; END IF;
      END LOOP;
    END IF;
  END LOOP;
  NEW.updated_at := now();
  RETURN NEW;
END $function$;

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
    gallery_media = CASE WHEN p_values ? 'gallery_media' THEN p_values->'gallery_media' ELSE gallery_media END,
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

CREATE OR REPLACE FUNCTION public.blade_public_showcase()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(x ORDER BY ord, rnd), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('provider_id', p.id, 'name', COALESCE(p.display_name, 'Professionnel'), 'path', g.path,
      'gallery_media', CASE WHEN pg.gallery_media ? g.path
        THEN jsonb_build_object(g.path, pg.gallery_media -> g.path) ELSE '{}'::jsonb END,
      'kind', CASE WHEN g.path ~* '\.(mp4|webm|mov)$' THEN 'video' ELSE 'image' END,
      'logo_path', pg.logo_path, 'logo_style', pg.logo_style) AS x,
      g.ord, random() AS rnd
    FROM public.blade_providers p
    JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
    CROSS JOIN LATERAL unnest(pg.gallery_paths) WITH ORDINALITY AS g(path, ord)
    WHERE p.status = 'active' AND p.opt_searchable AND g.path IS NOT NULL
    LIMIT 24
  ) t
$function$;

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.blade_validate_page()'::regprocedure)) IS DISTINCT FROM '9399b266f7b10bf8d5b57824581f2412'
     OR md5(pg_get_functiondef('public.blade_save_page(jsonb)'::regprocedure)) IS DISTINCT FROM '0688e1c518fae5daa69290cccaacc4d8'
     OR md5(pg_get_functiondef('public.blade_public_showcase()'::regprocedure)) IS DISTINCT FROM '50e6ca663214ec2c9d4fb1c2780ae875'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97' THEN
    RAISE EXCEPTION 'Définitions finales inattendues. Vérifie les fins de ligne LF.';
  END IF;
END
$check$;

DO $setup$
DECLARE a record; b record;
BEGIN
  SELECT id, user_id INTO a FROM public.blade_providers
    WHERE status = 'active' AND opt_searchable AND user_id IS NOT NULL ORDER BY id LIMIT 1;
  SELECT id, user_id INTO b FROM public.blade_providers
    WHERE status = 'active' AND opt_searchable AND user_id <> a.user_id ORDER BY id LIMIT 1;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Deux prestataires de test actifs et visibles sont nécessaires'; END IF;
  PERFORM set_config('test.a', a.id::text, true);
  PERFORM set_config('test.b', b.id::text, true);
  PERFORM set_config('test.user_b', b.user_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('role','authenticated','sub',a.user_id)::text, true);
  IF EXISTS (SELECT 1 FROM original_functions f JOIN pg_proc p ON f.oid = p.oid WHERE f.proacl IS DISTINCT FROM p.proacl)
     OR has_function_privilege('anon','public.blade_save_page(jsonb)','EXECUTE') THEN
    RAISE EXCEPTION 'Droits modifiés ou sauvegarde anonyme permise';
  END IF;
END
$setup$;

SET LOCAL ROLE authenticated;
DO $owner$
DECLARE a text := current_setting('test.a'); video text := a || '/test.mp4'; photo text := a || '/test.jpg';
  saved jsonb; invalid jsonb; expected jsonb := jsonb_build_object(
    video, '{"start":3.5,"end":63.5,"muted":true,"music":"test-1"}'::jsonb,
    photo, '{"music":"test-2"}'::jsonb);
BEGIN
  saved := public.blade_save_page(jsonb_build_object('gallery_paths', ARRAY[video,photo],
    'salon_address_visible', false, 'salon_address', 'Adresse test',
    'gallery_media', expected || '{"hors-galerie":{"music":"ignore"}}'::jsonb));
  IF saved->>'provider_id' IS DISTINCT FROM a OR saved->'gallery_media' IS DISTINCT FROM expected
     OR public.blade_save_page('{}')->'gallery_media' IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'Propriétaire, filtrage ou mise à jour partielle incorrects';
  END IF;
  FOR invalid IN SELECT value FROM jsonb_array_elements('[
    null, [], "x", {"start":-1}, {"start":"1"}, {"end":null}, {"start":1,"end":1},
    {"end":61}, {"start":2,"end":1}, {"start":2,"end":62.01}, {"muted":"true"},
    {"autre":true}, {"music":1}, {"music":""}, {"music":"Mauvais"}, {"music":"../piste"},
    {"music":"12345678901234567890123456789012345678901"}
  ]'::jsonb) LOOP
    BEGIN
      PERFORM public.blade_save_page(jsonb_build_object('gallery_media', jsonb_build_object(video, invalid)));
      RAISE EXCEPTION 'Réglage invalide accepté : %', invalid;
    EXCEPTION WHEN invalid_parameter_value THEN NULL;
    END;
  END LOOP;
  BEGIN
    PERFORM public.blade_save_page(jsonb_build_object('gallery_media', jsonb_build_object(repeat('x',16385), true)));
    RAISE EXCEPTION 'Taille excessive acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.blade_save_page('{"gallery_media":[]}');
    RAISE EXCEPTION 'Tableau accepté à la place du dictionnaire';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.blade_save_page(jsonb_build_object('gallery_paths', array_fill(video, ARRAY[13])));
    RAISE EXCEPTION 'Treizième média accepté';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Galerie limitée à 12 médias' THEN RAISE; END IF;
  END;
  PERFORM set_config('test.expected', expected::text, true);
END
$owner$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('role','authenticated','sub',current_setting('test.user_b'))::text, true);
SET LOCAL ROLE authenticated;
DO $other$
DECLARE a text := current_setting('test.a'); saved jsonb;
BEGIN
  saved := public.blade_save_page(jsonb_build_object('provider_id', a, 'gallery_media', current_setting('test.expected')::jsonb));
  IF saved->>'provider_id' IS DISTINCT FROM current_setting('test.b') OR saved->'gallery_media' IS DISTINCT FROM '{}'::jsonb THEN
    RAISE EXCEPTION 'B a conservé les réglages de A ou écrit chez A';
  END IF;
  BEGIN
    PERFORM public.blade_save_page(jsonb_build_object('gallery_paths',ARRAY[a || '/test.mp4']));
    RAISE EXCEPTION 'B a pu référencer un chemin de A';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Média de galerie invalide' THEN RAISE; END IF;
  END;
END
$other$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $visitor$
DECLARE a text := current_setting('test.a'); expected jsonb := current_setting('test.expected')::jsonb;
  page jsonb := public.blade_public_page(a::uuid)->'page'; items jsonb := public.blade_public_showcase(); k text;
BEGIN
  IF page->'gallery_media' IS DISTINCT FROM expected OR page ? 'salon_address' THEN
    RAISE EXCEPTION 'Réglages absents, modifiés par B ou adresse privée visible';
  END IF;
  FOR k IN SELECT jsonb_object_keys(expected) LOOP
    IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(items) i WHERE i->>'path' = k
                   AND i->'gallery_media' = jsonb_build_object(k, expected->k)) THEN
      RAISE EXCEPTION 'Réglages absents ou trop larges dans la vitrine';
    END IF;
  END LOOP;
END
$visitor$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('role','authenticated','sub',user_id)::text, true)
  FROM public.blade_providers WHERE id = current_setting('test.a')::uuid;
SET LOCAL ROLE authenticated;
DO $prune$
DECLARE photo text := current_setting('test.a') || '/test.jpg'; saved jsonb;
BEGIN
  saved := public.blade_save_page(jsonb_build_object('gallery_paths', ARRAY[photo]));
  IF saved->'gallery_media' IS DISTINCT FROM jsonb_build_object(photo, '{"music":"test-2"}'::jsonb) THEN
    RAISE EXCEPTION 'Réglage orphelin ou photo perdue';
  END IF;
END
$prune$;
RESET ROLE;

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_validate_page()'::regprocedure)) IS DISTINCT FROM '9399b266f7b10bf8d5b57824581f2412'
     OR md5(pg_get_functiondef('public.blade_save_page(jsonb)'::regprocedure)) IS DISTINCT FROM '0688e1c518fae5daa69290cccaacc4d8'
     OR md5(pg_get_functiondef('public.blade_public_showcase()'::regprocedure)) IS DISTINCT FROM '50e6ca663214ec2c9d4fb1c2780ae875'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97' THEN
    RAISE EXCEPTION 'État de la galerie inattendu. Vérifie les définitions et les fins de ligne LF.';
  END IF;
END
$guard$;

ALTER TABLE public.blade_provider_pages
  RENAME COLUMN gallery_media TO gallery_media_retire;

CREATE OR REPLACE FUNCTION public.blade_validate_page()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE q jsonb; o jsonb; s text; ids text[] := ARRAY[]::text[]; prefix text := NEW.provider_id::text || '/';
BEGIN
  IF NEW.accent_color !~ '^#[0-9A-Fa-f]{6}$' THEN RAISE EXCEPTION 'Couleur invalide'; END IF;
  IF NEW.font_key NOT IN ('classique','elegante','moderne','urbaine','douce') THEN RAISE EXCEPTION 'Police invalide'; END IF;
  IF NEW.booking_modes NOT IN ('both','domicile','deplacement') THEN RAISE EXCEPTION 'Lieux proposés invalides'; END IF;
  IF NEW.step_order NOT IN ('service','place','date') THEN RAISE EXCEPTION 'Ordre des étapes invalide'; END IF;
  IF NEW.layout NOT IN ('classique','agenda','vitrine','salon') THEN RAISE EXCEPTION 'Modèle de page invalide'; END IF;
  NEW.bio := NULLIF(trim(NEW.bio), ''); NEW.city := NULLIF(trim(NEW.city), ''); NEW.salon_address := NULLIF(trim(NEW.salon_address), '');
  NEW.instagram := NULLIF(trim(both '@ ' from coalesce(NEW.instagram, '')), ''); NEW.tiktok := NULLIF(trim(both '@ ' from coalesce(NEW.tiktok, '')), '');
  NEW.welcome_message := NULLIF(trim(NEW.welcome_message), ''); NEW.booking_rules := NULLIF(trim(NEW.booking_rules), '');
  NEW.logo_path := NULLIF(NEW.logo_path, ''); NEW.cover_path := NULLIF(NEW.cover_path, '');
  IF length(NEW.bio) > 1000 THEN RAISE EXCEPTION 'Présentation trop longue (1000 caractères max)'; END IF;
  IF length(NEW.city) > 80 THEN RAISE EXCEPTION 'Ville trop longue'; END IF;
  IF length(NEW.salon_address) > 200 THEN RAISE EXCEPTION 'Adresse trop longue'; END IF;
  IF length(NEW.welcome_message) > 600 THEN RAISE EXCEPTION 'Message d’accueil trop long (600 caractères max)'; END IF;
  IF length(NEW.booking_rules) > 1500 THEN RAISE EXCEPTION 'Conditions trop longues (1500 caractères max)'; END IF;
  IF NEW.instagram IS NOT NULL AND NEW.instagram !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'Nom Instagram invalide'; END IF;
  IF NEW.tiktok IS NOT NULL AND NEW.tiktok !~ '^[A-Za-z0-9._]{2,24}$' THEN RAISE EXCEPTION 'Nom TikTok invalide'; END IF;
  IF NEW.logo_path IS NOT NULL AND (left(NEW.logo_path, length(prefix)) <> prefix OR length(NEW.logo_path) > 200) THEN RAISE EXCEPTION 'Logo invalide'; END IF;
  IF NEW.cover_path IS NOT NULL AND (left(NEW.cover_path, length(prefix)) <> prefix OR length(NEW.cover_path) > 200) THEN RAISE EXCEPTION 'Couverture invalide'; END IF;
  IF cardinality(NEW.gallery_paths) > 12 THEN RAISE EXCEPTION 'Galerie limitée à 12 photos'; END IF;
  FOREACH s IN ARRAY NEW.gallery_paths LOOP
    IF s IS NULL OR left(s, length(prefix)) <> prefix OR length(s) > 200 THEN RAISE EXCEPTION 'Photo de galerie invalide'; END IF;
  END LOOP;
  IF cardinality(NEW.sections) > 5
     OR EXISTS(SELECT 1 FROM unnest(NEW.sections) x WHERE x IS NULL OR x NOT IN ('services','gallery','reviews','hours','map'))
     OR (SELECT count(DISTINCT x) FROM unnest(NEW.sections) x) <> cardinality(NEW.sections) THEN
    RAISE EXCEPTION 'Sections invalides';
  END IF;
  IF jsonb_typeof(NEW.custom_questions) IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.custom_questions) > 5 THEN RAISE EXCEPTION '5 questions maximum'; END IF;
  FOR q IN SELECT * FROM jsonb_array_elements(NEW.custom_questions) LOOP
    IF jsonb_typeof(q) IS DISTINCT FROM 'object' OR coalesce(q->>'id', '') !~ '^[a-z0-9-]{1,40}$' OR (q->>'id') = ANY(ids) THEN RAISE EXCEPTION 'Question invalide'; END IF;
    ids := ids || (q->>'id');
    IF length(trim(coalesce(q->>'label', ''))) NOT BETWEEN 2 AND 120 THEN RAISE EXCEPTION 'Intitulé de question invalide (2 à 120 caractères)'; END IF;
    IF coalesce(q->>'type', '') NOT IN ('text','choice','yesno') THEN RAISE EXCEPTION 'Type de question invalide'; END IF;
    IF jsonb_typeof(q->'required') IS DISTINCT FROM 'boolean' THEN RAISE EXCEPTION 'Question invalide'; END IF;
    IF q->>'type' = 'choice' THEN
      IF jsonb_typeof(q->'options') IS DISTINCT FROM 'array' OR jsonb_array_length(q->'options') NOT BETWEEN 2 AND 8 THEN RAISE EXCEPTION 'Une question à choix doit proposer 2 à 8 réponses'; END IF;
      FOR o IN SELECT * FROM jsonb_array_elements(q->'options') LOOP
        IF jsonb_typeof(o) IS DISTINCT FROM 'string' OR length(trim(o #>> '{}')) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'Réponse proposée invalide (1 à 60 caractères)'; END IF;
      END LOOP;
    END IF;
  END LOOP;
  NEW.updated_at := now();
  RETURN NEW;
END $function$;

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

CREATE OR REPLACE FUNCTION public.blade_public_showcase()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(jsonb_agg(x ORDER BY ord, rnd), '[]'::jsonb) FROM (
    SELECT jsonb_build_object('provider_id', p.id, 'name', COALESCE(p.display_name, 'Professionnel'), 'path', g.path,
      'kind', CASE WHEN g.path ~* '\.(mp4|webm|mov)$' THEN 'video' ELSE 'image' END,
      'logo_path', pg.logo_path, 'logo_style', pg.logo_style) AS x,
      g.ord, random() AS rnd
    FROM public.blade_providers p
    JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
    CROSS JOIN LATERAL unnest(pg.gallery_paths) WITH ORDINALITY AS g(path, ord)
    WHERE p.status = 'active' AND g.path IS NOT NULL
    LIMIT 24
  ) t
$function$;

CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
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
  SELECT CASE WHEN p.salon_address_visible THEN to_jsonb(p) - 'provider_id' - 'gallery_media_retire'
              ELSE to_jsonb(p) - 'provider_id' - 'gallery_media_retire' - 'salon_address' END INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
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

DO $check$
BEGIN
  IF md5(pg_get_functiondef('public.blade_validate_page()'::regprocedure)) IS DISTINCT FROM 'b07954b2be7575fab7c4e4b0302d58f1'
     OR md5(pg_get_functiondef('public.blade_save_page(jsonb)'::regprocedure)) IS DISTINCT FROM '532f366344169df4078bc8cddb0d2d37'
     OR md5(pg_get_functiondef('public.blade_public_showcase()'::regprocedure)) IS DISTINCT FROM '624e204e2e7733f38a821dca1232b7e9'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) IS DISTINCT FROM '817ce3829ea4f1b0fe814127bc7a90ec' THEN
    RAISE EXCEPTION 'Définitions finales inattendues. Vérifie les fins de ligne LF.';
  END IF;
END
$check$;

DO $restored$
DECLARE a uuid := current_setting('test.a')::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM original_functions f LEFT JOIN pg_proc p ON f.oid = p.oid
             WHERE f.hash IS DISTINCT FROM md5(pg_get_functiondef(p.oid)) OR f.proacl IS DISTINCT FROM p.proacl) THEN
    RAISE EXCEPTION 'Définitions ou droits non restaurés';
  END IF;
  IF (SELECT gallery_media_retire FROM public.blade_provider_pages WHERE provider_id = a)
      IS DISTINCT FROM jsonb_build_object(a::text || '/test.jpg', '{"music":"test-2"}'::jsonb) THEN
    RAISE EXCEPTION 'Valeurs non conservées au retour arrière';
  END IF;
  IF public.blade_public_page(a)->'page' ?| ARRAY['gallery_media','gallery_media_retire'] THEN
    RAISE EXCEPTION 'Réglages publics après retour arrière';
  END IF;
END
$restored$;
ROLLBACK;
