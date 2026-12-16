-- Likes et commentaires sur les photos et vidéos de la vitrine (galerie des prestataires).
-- Lecture publique (compteur et commentaires visibles) ; like et commentaire réservés aux comptes connectés.
-- Suppression d'un commentaire : son auteur, le prestataire de la vidéo ou le superadmin (masquage, rien n'est effacé).
BEGIN;

CREATE TABLE IF NOT EXISTS public.blade_media_likes (
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  path text NOT NULL CHECK (char_length(path) BETWEEN 1 AND 500),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, path, user_id)
);

CREATE TABLE IF NOT EXISTS public.blade_media_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  path text NOT NULL CHECK (char_length(path) BETWEEN 1 AND 500),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  author_name text NOT NULL CHECK (char_length(author_name) BETWEEN 1 AND 40),
  author_is_pro boolean NOT NULL DEFAULT false,
  body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz,
  hidden_by uuid
);
CREATE INDEX IF NOT EXISTS blade_media_comments_media_idx ON public.blade_media_comments (provider_id, path, created_at);
CREATE INDEX IF NOT EXISTS blade_media_comments_user_idx ON public.blade_media_comments (user_id, created_at);

-- Aucun accès direct : tout passe par les fonctions ci-dessous.
ALTER TABLE public.blade_media_likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blade_media_comments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_media_likes, public.blade_media_comments FROM PUBLIC, anon, authenticated;

-- Le média doit appartenir à la galerie d'un prestataire actif.
CREATE OR REPLACE FUNCTION public.blade_media_exists(p_provider uuid, p_path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.blade_providers p JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
                 WHERE p.id = p_provider AND p.status = 'active' AND public.blade_provider_visible(p.id) AND p_path = ANY (pg.gallery_paths));
$$;
REVOKE ALL ON FUNCTION public.blade_media_exists(uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.blade_media_social(p_provider uuid, p_path text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE me uuid := auth.uid(); moderator boolean;
BEGIN
  IF NOT public.blade_media_exists(p_provider, p_path) THEN RETURN NULL; END IF;
  moderator := me IS NOT NULL AND (public.blade_owns_provider(p_provider) OR public.is_superadmin());
  RETURN jsonb_build_object(
    'likes', (SELECT count(*) FROM public.blade_media_likes WHERE provider_id = p_provider AND path = p_path),
    'liked', me IS NOT NULL AND EXISTS (SELECT 1 FROM public.blade_media_likes WHERE provider_id = p_provider AND path = p_path AND user_id = me),
    'comments', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'author', c.author_name, 'body', c.body, 'created_at', c.created_at, 'is_pro', c.author_is_pro,
                    'can_delete', me IS NOT NULL AND (c.user_id = me OR moderator)) ORDER BY c.created_at)
                  FROM (SELECT * FROM public.blade_media_comments WHERE provider_id = p_provider AND path = p_path AND hidden_at IS NULL
                        ORDER BY created_at DESC LIMIT 100) c), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.blade_media_like(p_provider uuid, p_path text, p_like boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  IF NOT public.blade_media_exists(p_provider, p_path) THEN RAISE EXCEPTION 'Contenu introuvable' USING ERRCODE = 'P0002'; END IF;
  IF p_like THEN
    INSERT INTO public.blade_media_likes (provider_id, path, user_id) VALUES (p_provider, p_path, auth.uid()) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.blade_media_likes WHERE provider_id = p_provider AND path = p_path AND user_id = auth.uid();
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.blade_media_comment(p_provider uuid, p_path text, p_body text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE me uuid := auth.uid(); v_name text; v_id uuid; v_pro boolean := false;
BEGIN
  IF me IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  IF NOT public.blade_media_exists(p_provider, p_path) THEN RAISE EXCEPTION 'Contenu introuvable' USING ERRCODE = 'P0002'; END IF;
  IF char_length(btrim(coalesce(p_body, ''))) NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Commentaire de 1 à 500 caractères' USING ERRCODE = '22023'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('blade_media_comment:' || me::text));
  IF (SELECT count(*) FROM public.blade_media_comments WHERE user_id = me AND created_at > now() - interval '1 hour') >= 10 THEN
    RAISE EXCEPTION 'Trop de commentaires, réessaie plus tard' USING ERRCODE = '54000'; END IF;
  -- Nom affiché : nom du salon pour un pro, sinon le prénom seul. Jamais l'e-mail.
  SELECT display_name INTO v_name FROM public.blade_providers WHERE user_id = me AND status = 'active' LIMIT 1;
  v_pro := v_name IS NOT NULL;
  IF v_name IS NULL THEN
    SELECT split_part(btrim(coalesce(raw_user_meta_data->>'first_name', raw_user_meta_data->>'full_name', raw_user_meta_data->>'name', '')), ' ', 1)
      INTO v_name FROM auth.users WHERE id = me;
  END IF;
  v_name := left(coalesce(nullif(btrim(v_name), ''), 'Membre BLADE'), 40);
  -- Un client ne peut pas se faire passer pour BLADE, un modérateur ou un salon existant.
  IF NOT v_pro AND (position('@' in v_name) > 0 OR lower(v_name) ~ '^(blade|admin|support|moderat|equipe|staff)'
     OR EXISTS (SELECT 1 FROM public.blade_providers WHERE lower(btrim(display_name)) = lower(v_name))) THEN v_name := 'Membre BLADE'; END IF;
  INSERT INTO public.blade_media_comments (provider_id, path, user_id, author_name, author_is_pro, body)
  VALUES (p_provider, p_path, me, v_name, v_pro, btrim(p_body)) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.blade_media_comment_delete(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.blade_media_comments;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  SELECT * INTO c FROM public.blade_media_comments WHERE id = p_id AND hidden_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT (c.user_id = auth.uid() OR public.blade_owns_provider(c.provider_id) OR public.is_superadmin()) THEN
    RAISE EXCEPTION 'Action non autorisée' USING ERRCODE = '42501'; END IF;
  UPDATE public.blade_media_comments SET hidden_at = now(), hidden_by = auth.uid() WHERE id = p_id;
END $$;

REVOKE ALL ON FUNCTION public.blade_media_social(uuid, text), public.blade_media_like(uuid, text, boolean),
  public.blade_media_comment(uuid, text, text), public.blade_media_comment_delete(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_media_social(uuid, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_media_like(uuid, text, boolean), public.blade_media_comment(uuid, text, text),
  public.blade_media_comment_delete(uuid) TO authenticated;

COMMIT;
