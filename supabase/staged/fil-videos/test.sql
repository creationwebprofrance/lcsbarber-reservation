-- Simulation autonome après galerie-medias, avant fil-videos. Aucun appel réseau.
-- Jouer le fichier entier sur une base de test, y compris le ROLLBACK.
-- Fil public et notifications. Après galerie-medias, avant les fonctions Edge et le front.
-- Les réservations sont définitives même en cas d'échec de livraison (priorité à l'absence de doublons).
-- ALTER TABLE prend un verrou bref. Le compteur commence à zéro : basculer au changement de jour UTC
-- ou initialiser le compteur avec la consommation réelle avant d'activer les envois.
-- Contrôle préalable (zéro ligne attendue, arrêter aussi sur erreur).
-- SELECT 'État inattendu' WHERE
--   md5(pg_get_functiondef('public.blade_public_showcase()'::regprocedure)) <> '50e6ca663214ec2c9d4fb1c2780ae875'
--   OR md5(replace(pg_get_functiondef('public.blade_media_exists(uuid,text)'::regprocedure), chr(13), '')) <> '87bcb4d87d4677c495ea2323a8267656'
--   OR to_regclass('public.blade_media_likes') IS NULL
--   OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.blade_media_comments'::regclass
--              AND attname IN ('notified_at','notified_at_retire') AND NOT attisdropped);

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_public_showcase()'::regprocedure)) <> '50e6ca663214ec2c9d4fb1c2780ae875'
     OR md5(replace(pg_get_functiondef('public.blade_media_exists(uuid,text)'::regprocedure), chr(13), '')) <> '87bcb4d87d4677c495ea2323a8267656'
     OR to_regclass('public.blade_media_likes') IS NULL
     OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.blade_media_comments'::regclass
                AND attname IN ('notified_at','notified_at_retire') AND NOT attisdropped) THEN
    RAISE EXCEPTION 'Vérifie les migrations galerie-medias et video-likes-commentaires';
  END IF;
END
$guard$;

-- Les trois RPC sociales vérifient la galerie ici. Même visibilité que la vitrine, profil incomplet inclus.
CREATE OR REPLACE FUNCTION public.blade_media_exists(p_provider uuid, p_path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.blade_providers p JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
                 WHERE p.id = p_provider AND p.status = 'active' AND p.opt_searchable AND p_path = ANY (pg.gallery_paths));
$$;
REVOKE ALL ON FUNCTION public.blade_media_exists(uuid, text) FROM PUBLIC, anon, authenticated;

-- CREATE sans remplacement : toute collision doit bloquer cette installation.
ALTER TABLE public.blade_media_comments ADD COLUMN notified_at timestamptz;

CREATE TABLE public.blade_media_preferences (
  provider_id uuid PRIMARY KEY REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT true,
  enabled_since timestamptz NOT NULL DEFAULT '-infinity',
  digest_since timestamptz NOT NULL DEFAULT (now() - interval '24 hours'),
  last_digest_at timestamptz
);
ALTER TABLE public.blade_media_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Blade scoped media preferences" ON public.blade_media_preferences AS RESTRICTIVE
  FOR ALL TO authenticated USING (public.blade_owns_provider(provider_id))
  WITH CHECK (public.blade_owns_provider(provider_id));

CREATE TABLE public.blade_email_quota (
  day_utc date PRIMARY KEY,
  key_hashes text[] NOT NULL DEFAULT '{}',
  recipients integer NOT NULL DEFAULT 0 CHECK (recipients BETWEEN 0 AND 100),
  media integer NOT NULL DEFAULT 0 CHECK (media BETWEEN 0 AND 60 AND media <= recipients),
  digests integer NOT NULL DEFAULT 0 CHECK (digests BETWEEN 0 AND 40 AND digests <= media)
);
ALTER TABLE public.blade_email_quota ENABLE ROW LEVEL SECURITY;
-- Compteur global sans prestataire : aucun propriétaire possible, même un pro ne peut pas le lire.
CREATE POLICY "Blade scoped global email quota" ON public.blade_email_quota AS RESTRICTIVE
  FOR ALL USING (false) WITH CHECK (false);
REVOKE ALL ON public.blade_media_preferences, public.blade_email_quota FROM PUBLIC, anon, authenticated, service_role;

-- Même sélection que blade_public_showcase après galerie-medias, sans sa limite de 24 médias.
CREATE FUNCTION public.blade_public_videos() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH pros AS MATERIALIZED (
    SELECT p.id, p.display_name, pg.logo_path, pg.logo_style, pg.gallery_media, pg.gallery_paths,
           public.blade_profile_checklist(p.id) AS checklist
    FROM public.blade_providers p JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
    WHERE p.status = 'active' AND p.opt_searchable AND cardinality(pg.gallery_paths) > 0
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'provider_id', p.id, 'name', coalesce(p.display_name, 'Professionnel'), 'kind', 'video', 'path', g.path,
    'logo_path', p.logo_path, 'logo_style', p.logo_style,
    'gallery_media', CASE WHEN p.gallery_media ? g.path
      THEN jsonb_build_object(g.path, p.gallery_media -> g.path) ELSE '{}'::jsonb END,
    'bookable', coalesce((p.checklist->>'complete')::boolean, false) OR
      (coalesce((p.checklist->>'services')::boolean, false) AND EXISTS (
        SELECT FROM public.services s WHERE s.provider_id = p.id AND s.is_active AND s.price > 0))
  ) ORDER BY g.ord, p.id), '[]'::jsonb)
  FROM pros p CROSS JOIN LATERAL unnest(p.gallery_paths) WITH ORDINALITY AS g(path, ord)
  WHERE g.path ~* '\.(mp4|webm|mov)$';
$$;

-- Aucun identifiant fourni par le navigateur. Réactiver ne rattrape pas les interactions désactivées.
CREATE FUNCTION public.blade_media_emails(p_enabled boolean DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pid uuid;
BEGIN
  SELECT id INTO pid FROM public.blade_providers WHERE user_id = auth.uid() AND status = 'active';
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif' USING ERRCODE = '42501'; END IF;
  IF p_enabled IS NULL THEN
    RETURN coalesce((SELECT enabled FROM public.blade_media_preferences WHERE provider_id = pid), true);
  END IF;
  INSERT INTO public.blade_media_preferences AS pref (provider_id, enabled) VALUES (pid, p_enabled)
    ON CONFLICT (provider_id) DO UPDATE SET enabled = excluded.enabled,
      enabled_since = CASE WHEN excluded.enabled AND NOT pref.enabled THEN now() ELSE pref.enabled_since END;
  RETURN p_enabled;
END $$;

-- Une ligne verrouillée par jour UTC. Compter chaque destinataire avant la requête Resend.
CREATE FUNCTION public.blade_reserve_email_quota(p_count integer, p_media boolean, p_key text DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_count IS NULL OR p_count NOT BETWEEN 1 AND 100 OR p_media IS NULL THEN RETURN false; END IF;
  INSERT INTO public.blade_email_quota(day_utc) VALUES (d) ON CONFLICT DO NOTHING;
  UPDATE public.blade_email_quota SET recipients = recipients + p_count,
    key_hashes = CASE WHEN p_key IS NULL THEN key_hashes ELSE array_append(key_hashes, md5(p_key)) END,
    media = media + CASE WHEN p_media THEN p_count ELSE 0 END
  WHERE day_utc = d AND (p_key IS NULL OR NOT md5(p_key) = ANY(key_hashes))
    AND recipients + p_count <= 100 AND (NOT p_media OR media + p_count <= 60);
  RETURN FOUND;
END $$;

CREATE FUNCTION public.blade_claim_media_comment(p_comment uuid, p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE payload jsonb;
BEGIN
  SELECT jsonb_build_object('email', p.email, 'path', c.path, 'author', c.author_name, 'body', left(c.body, 280))
    INTO payload
  FROM public.blade_media_comments c JOIN public.blade_providers p ON p.id = c.provider_id
  LEFT JOIN public.blade_media_preferences pref ON pref.provider_id = p.id
  WHERE c.id = p_comment AND c.user_id = p_actor AND c.user_id <> p.user_id
    AND c.hidden_at IS NULL AND c.notified_at IS NULL
    AND c.created_at > now() - interval '10 minutes' AND c.created_at <= now()
    AND p.status = 'active' AND p.opt_searchable AND p.opt_auto_emails AND nullif(trim(p.email),'') IS NOT NULL
    AND coalesce(pref.enabled, true) AND c.created_at >= coalesce(pref.enabled_since, '-infinity')
    AND c.path ~* '\.(mp4|webm|mov)$' AND public.blade_media_exists(p.id, c.path)
  FOR UPDATE OF c;
  IF payload IS NULL THEN RETURN NULL; END IF;
  IF NOT public.blade_reserve_email_quota(1, true) THEN RETURN NULL; END IF;
  UPDATE public.blade_media_comments SET notified_at = now() WHERE id = p_comment AND notified_at IS NULL;
  IF FOUND THEN RETURN payload; END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.blade_claim_media_digests() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE d date := (now() AT TIME ZONE 'UTC')::date;
        capacity integer; batch jsonb; n integer;
BEGIN
  INSERT INTO public.blade_email_quota(day_utc) VALUES (d) ON CONFLICT DO NOTHING;
  SELECT least(40 - digests, 60 - media, 100 - recipients) INTO capacity
    FROM public.blade_email_quota WHERE day_utc = d FOR UPDATE;

  -- Conserver le début de la première période même si la file dépasse le plafond du jour.
  INSERT INTO public.blade_media_preferences(provider_id)
    SELECT DISTINCT l.provider_id FROM public.blade_media_likes l
    WHERE l.created_at >= now() - interval '24 hours'
    ON CONFLICT DO NOTHING;
  IF capacity <= 0 THEN RETURN '[]'::jsonb; END IF;

  WITH eligible AS MATERIALIZED (
    SELECT p.id, p.email, pref.digest_since, l.path, l.user_id, l.created_at
    FROM public.blade_media_preferences pref
    JOIN public.blade_providers p ON p.id = pref.provider_id
    JOIN public.blade_media_likes l ON l.provider_id = p.id
    WHERE p.status = 'active' AND p.opt_searchable AND p.opt_auto_emails AND pref.enabled
      AND nullif(trim(p.email), '') IS NOT NULL AND p.user_id <> l.user_id
      AND (pref.last_digest_at IS NULL OR (pref.last_digest_at AT TIME ZONE 'UTC')::date < d)
      AND l.created_at >= greatest(pref.digest_since, pref.enabled_since) AND l.created_at < now()
      AND l.path ~* '\.(mp4|webm|mov)$' AND public.blade_media_exists(p.id, l.path)
  ), candidates AS (
    SELECT id, email, count(DISTINCT user_id) AS people,
      bool_and((created_at AT TIME ZONE 'Europe/Paris')::date = (now() AT TIME ZONE 'Europe/Paris')::date - 1) AS yesterday
    FROM eligible
    GROUP BY id, email ORDER BY min(digest_since), id LIMIT capacity
  ), claimed AS (
    UPDATE public.blade_media_preferences pref SET last_digest_at = now(), digest_since = now()
    FROM candidates c WHERE pref.provider_id = c.id AND pref.enabled
      AND (pref.last_digest_at IS NULL OR (pref.last_digest_at AT TIME ZONE 'UTC')::date < d)
    RETURNING pref.provider_id, c.email, c.people, c.yesterday
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('email', c.email, 'people', c.people, 'yesterday', c.yesterday, 'items', (
    SELECT jsonb_agg(x ORDER BY x.likes DESC, x.path) FROM (
      SELECT e.path, count(*) AS likes FROM eligible e WHERE e.id = c.provider_id
      GROUP BY e.path ORDER BY likes DESC, e.path LIMIT 5
    ) x
  ))), '[]'::jsonb) INTO batch FROM claimed c;

  n := jsonb_array_length(batch);
  IF n > 0 THEN
    IF NOT public.blade_reserve_email_quota(n, true) THEN RAISE EXCEPTION 'Quota indisponible'; END IF;
    UPDATE public.blade_email_quota SET digests = digests + n WHERE day_utc = d;
  END IF;
  RETURN batch;
END $$;

REVOKE ALL ON FUNCTION public.blade_public_videos(), public.blade_media_emails(boolean),
  public.blade_reserve_email_quota(integer,boolean,text), public.blade_claim_media_comment(uuid,uuid),
  public.blade_claim_media_digests() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_public_videos() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_media_emails(boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.blade_reserve_email_quota(integer,boolean,text),
  public.blade_claim_media_comment(uuid,uuid), public.blade_claim_media_digests() TO service_role;

DO $setup$
DECLARE a record; b record; vid text; cid uuid;
BEGIN
  IF has_function_privilege('anon','public.blade_media_emails(boolean)','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.blade_media_emails(boolean)','EXECUTE')
    OR EXISTS (SELECT FROM pg_proc f WHERE f.oid IN (
      'public.blade_claim_media_comment(uuid,uuid)'::regprocedure,
      'public.blade_claim_media_digests()'::regprocedure,
      'public.blade_reserve_email_quota(integer,boolean,text)'::regprocedure)
      AND (has_function_privilege('anon',f.oid,'EXECUTE')
       OR has_function_privilege('authenticated',f.oid,'EXECUTE')
       OR NOT has_function_privilege('service_role',f.oid,'EXECUTE'))) THEN
    RAISE EXCEPTION 'Droits RPC incorrects';
  END IF;
  IF EXISTS (SELECT FROM pg_class t WHERE t.oid IN ('public.blade_media_preferences'::regclass,
             'public.blade_email_quota'::regclass) AND (NOT t.relrowsecurity
             OR has_table_privilege('anon', t.oid, 'SELECT,INSERT,UPDATE,DELETE')
             OR has_table_privilege('authenticated', t.oid, 'SELECT,INSERT,UPDATE,DELETE'))) THEN
    RAISE EXCEPTION 'RLS ou droits incorrects';
  END IF;
  SELECT p.id, p.user_id INTO a FROM public.blade_providers p
    JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
    WHERE p.status = 'active' AND p.opt_searchable AND p.opt_auto_emails
      AND public.blade_provider_visible(p.id) AND nullif(trim(p.email), '') IS NOT NULL
    ORDER BY p.id LIMIT 1;
  SELECT id, user_id INTO b FROM public.blade_providers
    WHERE status = 'active' AND user_id <> a.user_id ORDER BY id LIMIT 1;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Deux pros actifs requis dont un visible avec page et e-mails actifs'; END IF;
  PERFORM set_config('test.a', a.id::text, true);
  PERFORM set_config('test.ua', a.user_id::text, true);
  PERFORM set_config('test.ub', b.user_id::text, true);
  vid := a.id::text || '/' || gen_random_uuid()::text;
  PERFORM set_config('test.vid', vid, true);

  UPDATE public.blade_provider_pages SET gallery_paths = ARRAY(
    SELECT vid || i || '.mp4' FROM generate_series(1,6) i) || ARRAY[vid || '.jpg'],
    gallery_media = jsonb_build_object(vid || '1.mp4', '{"muted":true}'::jsonb)
    WHERE provider_id = a.id;
  INSERT INTO public.blade_media_comments(provider_id,user_id,path,body,author_name)
    VALUES (a.id,b.user_id,vid || '1.mp4',repeat('é',300),'Test') RETURNING id INTO cid;
  PERFORM set_config('test.comment', cid::text, true);
  INSERT INTO public.blade_media_likes(provider_id,user_id,path,created_at)
    SELECT a.id, b.user_id, vid || i || '.mp4', now() - interval '1 minute' FROM generate_series(1,6) i;
  INSERT INTO public.blade_media_likes(provider_id,user_id,path,created_at)
    VALUES (a.id,a.user_id,vid || '1.mp4',now() - interval '1 minute');
  INSERT INTO public.blade_media_preferences(provider_id,enabled)
    SELECT id,false FROM public.blade_providers WHERE id NOT IN (a.id,b.id);
  PERFORM set_config('request.jwt.claims', json_build_object('role','authenticated','sub',a.user_id)::text, true);
END
$setup$;

SET LOCAL ROLE anon;
DO $feed$
DECLARE feed jsonb := public.blade_public_videos(); vid text := current_setting('test.vid');
BEGIN
  IF NOT feed @> jsonb_build_array(jsonb_build_object('path',vid || '1.mp4',
      'gallery_media',jsonb_build_object(vid || '1.mp4','{"muted":true}'::jsonb)))
     OR EXISTS (SELECT FROM jsonb_array_elements(feed) x WHERE x->>'kind' <> 'video'
        OR x - ARRAY['provider_id','name','path','kind','logo_path','logo_style','gallery_media','bookable'] <> '{}'::jsonb)
    THEN RAISE EXCEPTION 'Fil incorrect ou champ privé'; END IF;
END
$feed$;
RESET ROLE;

SET LOCAL ROLE authenticated;
DO $pref$
BEGIN
  IF public.blade_media_emails() IS NOT TRUE THEN RAISE EXCEPTION 'Option inactive par défaut'; END IF;
  PERFORM public.blade_media_emails(false);
  IF public.blade_media_emails() IS NOT FALSE THEN RAISE EXCEPTION 'Désactivation impossible'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('role','authenticated','sub',current_setting('test.ub'))::text, true);
  IF public.blade_media_emails() IS NOT TRUE THEN RAISE EXCEPTION 'Option partagée entre A et B'; END IF;
  PERFORM public.blade_media_emails(false);
END
$pref$;
RESET ROLE;

DO $check$
DECLARE a uuid := current_setting('test.a')::uuid; ua uuid := current_setting('test.ua')::uuid;
  ub uuid := current_setting('test.ub')::uuid; cid uuid := current_setting('test.comment')::uuid;
  vid text := current_setting('test.vid') || '1.mp4'; bad uuid; payload jsonb;
BEGIN
  IF public.blade_claim_media_comment(cid,ub) IS NOT NULL THEN RAISE EXCEPTION 'Commentaire malgré opposition'; END IF;
  IF public.blade_claim_media_digests() <> '[]'::jsonb THEN RAISE EXCEPTION 'Résumé malgré opposition'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('role','authenticated','sub',ua)::text, true);
  PERFORM public.blade_media_emails(true);
  -- Simuler une réactivation antérieure aux interactions synthétiques.
  UPDATE public.blade_media_preferences SET enabled_since = now() - interval '2 minutes' WHERE provider_id = a;
  IF public.blade_claim_media_comment(cid,ua) IS NOT NULL THEN RAISE EXCEPTION 'Usurpation'; END IF;
  INSERT INTO public.blade_media_comments(provider_id,user_id,path,author_name,body,created_at)
    VALUES (a,ua,vid,'Test','Test',now()) RETURNING id INTO bad;
  IF public.blade_claim_media_comment(bad,ua) IS NOT NULL THEN RAISE EXCEPTION 'Auto-commentaire'; END IF;
  INSERT INTO public.blade_media_comments(provider_id,user_id,path,author_name,body,created_at)
    VALUES (a,ub,vid,'Test','Test',now() - interval '10 minutes') RETURNING id INTO bad;
  IF public.blade_claim_media_comment(bad,ub) IS NOT NULL THEN RAISE EXCEPTION 'Commentaire périmé'; END IF;
  payload := public.blade_claim_media_comment(cid,ub);
  IF length(payload->>'body') IS DISTINCT FROM 280 OR payload->>'path' IS DISTINCT FROM vid
     OR public.blade_claim_media_comment(cid,ub) IS NOT NULL THEN RAISE EXCEPTION 'Extrait ou doublon'; END IF;
  payload := public.blade_claim_media_digests();
  IF jsonb_array_length(payload) IS DISTINCT FROM 1 OR payload#>>'{0,people}' IS DISTINCT FROM '1'
    OR jsonb_array_length(payload#>'{0,items}') IS DISTINCT FROM 5
    OR payload#>>'{0,items,0,likes}' IS DISTINCT FROM '1'
    OR public.blade_claim_media_digests() <> '[]'::jsonb THEN RAISE EXCEPTION 'Résumé ou doublon'; END IF;
  IF NOT public.blade_reserve_email_quota(58,true) THEN RAISE EXCEPTION 'Quota médias'; END IF;
  IF public.blade_reserve_email_quota(1,true) THEN RAISE EXCEPTION 'Plafond médias'; END IF;
  IF NOT public.blade_reserve_email_quota(1,false,'test') THEN RAISE EXCEPTION 'Première réservation'; END IF;
  IF public.blade_reserve_email_quota(1,false,'test') THEN RAISE EXCEPTION 'Rejeu'; END IF;
  IF NOT public.blade_reserve_email_quota(39,false) THEN RAISE EXCEPTION 'Quota global'; END IF;
  IF public.blade_reserve_email_quota(1,false) THEN RAISE EXCEPTION 'Plafond global'; END IF;
END
$check$;

-- Un seul média et aucune prestation, sans exemption superadmin.
DO $incomplete$
DECLARE pid uuid := gen_random_uuid(); actor uuid;
BEGIN
  SELECT u.id INTO actor FROM auth.users u
    WHERE (SELECT count(*) FROM public.blade_media_comments c
           WHERE c.user_id = u.id AND c.created_at > now() - interval '1 hour') < 10
    LIMIT 1;
  IF actor IS NULL THEN RAISE EXCEPTION 'Compte avec quota de commentaires disponible requis'; END IF;
  INSERT INTO public.blade_providers(id,user_id,display_name,status,opt_searchable)
    VALUES (pid,gen_random_uuid(),'Salon incomplet','active',true);
  INSERT INTO public.blade_provider_pages(provider_id,gallery_paths)
    VALUES (pid,ARRAY[pid::text || '/test.mp4']);
  IF (public.blade_profile_checklist(pid)->>'complete')::boolean IS DISTINCT FROM false
     OR public.blade_provider_visible(pid) THEN RAISE EXCEPTION 'Profil incomplet attendu'; END IF;
  PERFORM set_config('test.incomplete',pid::text,true);
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',actor)::text,true);
END
$incomplete$;

SET LOCAL ROLE authenticated;
DO $social$
DECLARE pid uuid := current_setting('test.incomplete')::uuid; vid text := pid::text || '/test.mp4';
  cid uuid; result jsonb;
BEGIN
  PERFORM public.blade_media_like(pid,vid,true);
  cid := public.blade_media_comment(pid,vid,'Test vidéo');
  result := public.blade_media_social(pid,vid);
  IF result->>'liked' IS DISTINCT FROM 'true' OR result->>'likes' IS DISTINCT FROM '1'
     OR cid IS NULL OR result#>>'{comments,0,id}' IS DISTINCT FROM cid::text THEN
    RAISE EXCEPTION 'Like ou commentaire absent sur un profil incomplet cherchable';
  END IF;
END
$social$;
RESET ROLE;

UPDATE public.blade_providers SET opt_searchable = false WHERE id = current_setting('test.incomplete')::uuid;
SET LOCAL ROLE authenticated;
DO $unsearchable$
DECLARE pid uuid := current_setting('test.incomplete')::uuid; vid text := pid::text || '/test.mp4';
BEGIN
  IF public.blade_media_social(pid,vid) IS NOT NULL THEN RAISE EXCEPTION 'Lecture sur un profil non cherchable'; END IF;
  BEGIN
    PERFORM public.blade_media_like(pid,vid,true);
    RAISE EXCEPTION 'Like accepté sur un profil non cherchable';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
  BEGIN
    PERFORM public.blade_media_comment(pid,vid,'Test refus');
    RAISE EXCEPTION 'Commentaire accepté sur un profil non cherchable';
  EXCEPTION WHEN SQLSTATE 'P0002' THEN NULL;
  END;
END
$unsearchable$;
RESET ROLE;

-- Retour arrière dans la même transaction.

SET LOCAL lock_timeout = '5s';
DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.blade_media_exists(uuid,text)'::regprocedure)) <> '54e7fddcc0176777587cb4b0c913ec40' THEN
    RAISE EXCEPTION 'Définition inattendue de blade_media_exists';
  END IF;
END
$guard$;

-- Rétablir le contrôle de profil de 20261216120000_blade_video_likes_commentaires.
CREATE OR REPLACE FUNCTION public.blade_media_exists(p_provider uuid, p_path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.blade_providers p JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
                 WHERE p.id = p_provider AND p.status = 'active' AND public.blade_provider_visible(p.id) AND p_path = ANY (pg.gallery_paths));
$$;
REVOKE ALL ON FUNCTION public.blade_media_exists(uuid, text) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.blade_public_videos(), public.blade_media_emails(boolean),
  public.blade_reserve_email_quota(integer,boolean,text), public.blade_claim_media_comment(uuid,uuid),
  public.blade_claim_media_digests() FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.blade_public_videos(), public.blade_media_emails(boolean),
  public.blade_claim_media_comment(uuid,uuid), public.blade_claim_media_digests();
DROP FUNCTION public.blade_reserve_email_quota(integer,boolean,text);
ALTER TABLE public.blade_media_comments RENAME COLUMN notified_at TO notified_at_retire;
ALTER TABLE public.blade_media_preferences RENAME TO blade_media_preferences_retire;
ALTER TABLE public.blade_email_quota RENAME TO blade_email_quota_retire;

DO $rollback$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_media_exists(uuid,text)'::regprocedure), chr(13), '')) <> '87bcb4d87d4677c495ea2323a8267656'
     OR to_regprocedure('public.blade_public_videos()') IS NOT NULL
     OR to_regprocedure('public.blade_claim_media_digests()') IS NOT NULL
     OR NOT EXISTS (SELECT FROM public.blade_media_comments WHERE id = current_setting('test.comment')::uuid
                    AND notified_at_retire IS NOT NULL)
     OR NOT EXISTS (SELECT FROM public.blade_media_preferences_retire
                    WHERE provider_id = current_setting('test.a')::uuid AND last_digest_at IS NOT NULL)
     OR NOT EXISTS (SELECT FROM public.blade_email_quota_retire WHERE recipients = 100) THEN
    RAISE EXCEPTION 'Retour arrière incorrect';
  END IF;
END
$rollback$;
ROLLBACK;
