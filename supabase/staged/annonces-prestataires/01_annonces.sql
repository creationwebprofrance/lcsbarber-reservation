-- En attente d’application. À installer avant blade-notify et le front.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF to_regclass('public.blade_announcements') IS NOT NULL
    OR to_regclass('public.blade_announcement_recipients') IS NOT NULL
    OR to_regclass('public.blade_announcements_retire') IS NOT NULL
    OR to_regclass('public.blade_announcement_recipients_retire') IS NOT NULL THEN
    RAISE EXCEPTION 'Tables des annonces déjà présentes ou retirées. Vérifie les données avant toute reprise.';
  END IF;
END $$;

CREATE TABLE public.blade_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 3 AND 120),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 10 AND 3000),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.blade_announcement_recipients (
  announcement_id uuid REFERENCES public.blade_announcements(id) ON DELETE CASCADE,
  provider_id uuid REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  email_requested boolean NOT NULL DEFAULT false,
  attempts integer NOT NULL DEFAULT 0,
  read_at timestamptz, reserved_at timestamptz, sent_at timestamptz, failed_at timestamptz,
  PRIMARY KEY (announcement_id, provider_id)
);
CREATE INDEX blade_announcement_provider_idx ON public.blade_announcement_recipients(provider_id);
ALTER TABLE public.blade_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blade_announcement_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_announcements, public.blade_announcement_recipients FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.blade_admin_create_announcement(p_title text, p_body text, p_providers uuid[], p_email boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE news uuid; targets uuid[]; target_count integer;
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  p_title := btrim(p_title, E' \t\r\n');
  p_body := btrim(p_body, E' \t\r\n');
  IF (length(p_title) BETWEEN 3 AND 120 AND length(p_body) BETWEEN 10 AND 3000) IS NOT TRUE THEN
    RAISE EXCEPTION 'Titre ou message invalide' USING ERRCODE = '22023';
  END IF;
  targets := ARRAY(SELECT DISTINCT unnest(p_providers));
  IF cardinality(targets) NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Choisis entre 1 et 200 prestataires' USING ERRCODE = '22023';
  END IF;
  PERFORM id FROM public.blade_providers WHERE id = ANY(targets) AND status = 'active' ORDER BY id FOR SHARE;
  GET DIAGNOSTICS target_count = ROW_COUNT;
  IF target_count <> cardinality(targets) THEN
    RAISE EXCEPTION 'Destinataire absent ou inactif' USING ERRCODE = '22023';
  END IF;
  -- Sérialise les créations identiques.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_title || p_body, 0));
  IF EXISTS (SELECT FROM public.blade_announcements WHERE title = p_title AND body = p_body
             AND created_at > clock_timestamp() - interval '5 minutes') THEN
    RAISE EXCEPTION 'Annonce déjà créée' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.blade_announcements(title, body, created_by)
    VALUES (p_title, p_body, auth.uid()) RETURNING id INTO news;
  INSERT INTO public.blade_announcement_recipients(announcement_id, provider_id, email_requested)
    SELECT news, unnest(targets), coalesce(p_email, false);
  RETURN news;
END $$;

CREATE FUNCTION public.blade_admin_announcements()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(a) || jsonb_build_object('recipients', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'provider_id', p.id, 'name', coalesce(nullif(trim(p.display_name), ''), 'Professionnel'),
      'read_at', r.read_at, 'sent_at', r.sent_at, 'failed_at', r.failed_at,
      'email_requested', r.email_requested,
      'pending', r.sent_at IS NULL AND r.failed_at IS NULL AND r.reserved_at IS NOT NULL
    ) ORDER BY p.display_name, p.id), '[]'::jsonb)
    FROM public.blade_announcement_recipients r JOIN public.blade_providers p ON p.id = r.provider_id
    WHERE r.announcement_id = a.id
  )) ORDER BY a.created_at DESC, a.id), '[]'::jsonb)
  FROM (SELECT id, title, body, created_at FROM public.blade_announcements ORDER BY created_at DESC, id LIMIT 20) a);
END $$;

CREATE FUNCTION public.blade_admin_announcement_targets()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  RETURN (SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.name, t.provider_id), '[]'::jsonb)
    FROM (SELECT id AS provider_id, coalesce(nullif(trim(display_name), ''), 'Professionnel') AS name,
      nullif(trim(email), '') IS NOT NULL AS has_email, public.blade_profile_opted_out(id) AS opted_out
      FROM public.blade_providers WHERE status = 'active') t);
END $$;

CREATE FUNCTION public.blade_my_announcements()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY t.created_at DESC, t.id), '[]'::jsonb)
  FROM (SELECT a.id, a.title, a.body, a.created_at FROM public.blade_announcements a
    JOIN public.blade_announcement_recipients r ON r.announcement_id = a.id
    JOIN public.blade_providers p ON p.id = r.provider_id
    WHERE p.user_id = auth.uid() AND p.status = 'active' AND r.read_at IS NULL
      AND a.created_at > statement_timestamp() - interval '60 days'
    ORDER BY a.created_at DESC, a.id LIMIT 5) t;
$$;

CREATE FUNCTION public.blade_read_announcement(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.blade_announcement_recipients r SET read_at = clock_timestamp()
  FROM public.blade_providers p WHERE r.announcement_id = p_id AND r.read_at IS NULL
    AND p.id = r.provider_id AND p.user_id = auth.uid() AND p.status = 'active';
$$;

CREATE FUNCTION public.blade_reserve_announcement_email(p_announcement uuid, p_provider uuid, p_sender uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE target record; tries integer;
BEGIN
  IF NOT EXISTS (SELECT FROM public.user_roles WHERE user_id = p_sender AND role = 'superadmin') THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  SELECT r.*, nullif(trim(p.email), '') AS email, coalesce(nullif(trim(p.display_name), ''), 'Professionnel') AS name,
         a.title, a.body INTO target
    FROM public.blade_announcement_recipients r JOIN public.blade_providers p ON p.id = r.provider_id
    JOIN public.blade_announcements a ON a.id = r.announcement_id
    WHERE r.announcement_id = p_announcement AND r.provider_id = p_provider AND p.status = 'active'
    FOR UPDATE OF r;
  IF NOT FOUND OR NOT target.email_requested THEN RETURN jsonb_build_object('reason', 'ineligible'); END IF;
  IF target.sent_at IS NOT NULL THEN RETURN jsonb_build_object('reason', 'sent'); END IF;
  -- Résultat inconnu : l'e-mail est peut-être parti, on ne le renvoie jamais.
  IF target.reserved_at IS NOT NULL AND target.failed_at IS NULL THEN
    RETURN jsonb_build_object('reason', 'pending');
  END IF;
  IF public.blade_profile_opted_out(p_provider) THEN RETURN jsonb_build_object('reason', 'opted_out'); END IF;
  IF target.email IS NULL THEN RETURN jsonb_build_object('reason', 'no_email'); END IF;
  -- 50 e-mails d'annonce par 24 h : le reste du quota commun (100 par jour) sert aux rendez-vous.
  PERFORM pg_advisory_xact_lock(hashtextextended('blade_announcement_email', 0));
  IF (SELECT count(*) FROM public.blade_announcement_recipients
      WHERE reserved_at > clock_timestamp() - interval '24 hours' AND failed_at IS NULL) >= 50 THEN
    RETURN jsonb_build_object('reason', 'quota');
  END IF;
  UPDATE public.blade_announcement_recipients
    SET reserved_at = clock_timestamp(), failed_at = NULL, attempts = attempts + 1
    WHERE announcement_id = p_announcement AND provider_id = p_provider RETURNING attempts INTO tries;
  RETURN jsonb_build_object('email', target.email, 'name', target.name, 'title', target.title, 'body', target.body, 'attempt', tries);
END $$;

CREATE FUNCTION public.blade_finish_announcement_email(p_announcement uuid, p_provider uuid, p_sent boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.blade_announcement_recipients
    SET sent_at = CASE WHEN p_sent THEN clock_timestamp() END,
        failed_at = CASE WHEN NOT p_sent THEN clock_timestamp() END
    WHERE announcement_id = p_announcement AND provider_id = p_provider AND p_sent IS NOT NULL
      AND reserved_at IS NOT NULL AND sent_at IS NULL AND failed_at IS NULL;
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION public.blade_admin_create_announcement(text, text, uuid[], boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_create_announcement(text, text, uuid[], boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.blade_admin_announcements() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_announcements() TO authenticated;
REVOKE ALL ON FUNCTION public.blade_admin_announcement_targets() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_announcement_targets() TO authenticated;
REVOKE ALL ON FUNCTION public.blade_my_announcements() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_my_announcements() TO authenticated;
REVOKE ALL ON FUNCTION public.blade_read_announcement(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_read_announcement(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.blade_reserve_announcement_email(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_reserve_announcement_email(uuid, uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.blade_finish_announcement_email(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_finish_announcement_email(uuid, uuid, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
