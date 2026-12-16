-- Indisponibilités privées et calendrier public, préparés uniquement.
-- Appliquer avant les deux fonctions Edge. Les réservations existantes restent intactes.
-- Risque : l'occupation est publique. Ne jamais exposer note, identifiant ou type d'occupation.
-- Contrôle préalable (zéro ligne attendu, puis test.sql sur une base de test) :
-- SELECT n FROM unnest(ARRAY['blade_provider_unavailability','blade_provider_unavailability_retire',
--   'blade_provider_unavailability_pkey_retire','blade_unavailability_period_retire']) n
-- WHERE to_regclass('public.' || n) IS NOT NULL
-- UNION ALL SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
-- AND proname ~ '^blade_(public_busy|my_unavailability|add_unavailability|remove_unavailability)(_retire)?$'
-- UNION ALL SELECT f FROM unnest(ARRAY['public.blade_owns_provider(uuid)','public.blade_provider_visible(uuid)',
--   'public.blade_my_provider_id()','public.has_role(uuid,public.app_role)']) f WHERE to_regprocedure(f) IS NULL
-- UNION ALL SELECT 'LCS absent' WHERE NOT EXISTS (SELECT 1 FROM public.blade_providers
--   WHERE user_id = 'da0b2f45-1ee1-441e-a06d-3bd046615ca8' AND status = 'active');

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regclass('public.blade_provider_unavailability_retire') IS NOT NULL
     OR to_regclass('public.blade_provider_unavailability_pkey_retire') IS NOT NULL
     OR to_regclass('public.blade_unavailability_period_retire') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
       AND proname ~ '^blade_(public_busy|my_unavailability|add_unavailability|remove_unavailability)(_retire)?$') THEN
    RAISE EXCEPTION 'Une version existe déjà ou le retour arrière serait impossible';
  END IF;
  -- Vérifier les dépendances même si les fonctions PL/pgSQL ne sont pas encore appelées.
  PERFORM public.blade_owns_provider(p.id), public.blade_my_provider_id(),
          public.blade_provider_visible(p.id), public.has_role(p.user_id, 'superadmin')
    FROM public.blade_providers p LIMIT 0;
  PERFORM b.provider_id, b.appointment_date, b.appointment_time, b.status, s.duration_minutes
    FROM public.bookings b JOIN public.services s ON s.id = b.service_id LIMIT 0;
  PERFORM h.provider_id, h.day_of_week, h.mode, h.start_time, h.end_time FROM public.blade_provider_hours h LIMIT 0;
  PERFORM h.day_of_week, h.mode, h.start_time, h.end_time, h.is_available FROM public.calendar_settings h LIMIT 0;
  PERFORM o.provider_id, o.date, o.mode, o.start_time, o.end_time, o.is_available FROM public.blade_provider_date_overrides o LIMIT 0;
  PERFORM o.date, o.mode, o.start_time, o.end_time, o.is_available FROM public.date_overrides o LIMIT 0;
END $guard$;

CREATE TABLE public.blade_provider_unavailability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  note text CHECK (char_length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (isfinite(starts_at) AND isfinite(ends_at) AND ends_at > starts_at
         AND ends_at - starts_at <= interval '31 days')
);
CREATE INDEX blade_unavailability_period ON public.blade_provider_unavailability(provider_id, ends_at, starts_at);
ALTER TABLE public.blade_provider_unavailability ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Blade scoped unavailability" ON public.blade_provider_unavailability
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.blade_owns_provider(provider_id)) WITH CHECK (public.blade_owns_provider(provider_id));
-- Aucune politique permissive, l'agenda passe exclusivement par les RPC.
REVOKE ALL ON public.blade_provider_unavailability FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT (provider_id, starts_at, ends_at) ON public.blade_provider_unavailability TO service_role;

CREATE FUNCTION public.blade_my_unavailability()
RETURNS SETOF public.blade_provider_unavailability
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pid uuid := public.blade_my_provider_id();
BEGIN
  IF pid IS NULL OR public.blade_owns_provider(pid) IS NOT TRUE THEN
    RAISE EXCEPTION 'Compte prestataire non actif' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT u.* FROM public.blade_provider_unavailability u
    WHERE u.provider_id = pid AND u.ends_at > now() ORDER BY u.starts_at, u.id;
END $$;
REVOKE ALL ON FUNCTION public.blade_my_unavailability() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_my_unavailability() TO authenticated;

CREATE FUNCTION public.blade_add_unavailability(p_date date, p_start time, p_end time, p_note text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pid uuid := public.blade_my_provider_id();
  local_start timestamp;
  local_end timestamp;
  a timestamptz;
  b timestamptz;
  new_id uuid;
BEGIN
  IF pid IS NULL OR public.blade_owns_provider(pid) IS NOT TRUE THEN
    RAISE EXCEPTION 'Compte prestataire non actif' USING ERRCODE = '42501';
  END IF;
  IF p_date IS NULL OR NOT isfinite(p_date) OR (p_start IS NULL) <> (p_end IS NULL)
     OR p_start = time '24:00' OR p_start = p_end OR char_length(p_note) > 200 THEN
    RAISE EXCEPTION 'Vérifie la date, les heures et la longueur de ta note.' USING ERRCODE = '22023';
  END IF;
  local_start := p_date + coalesce(p_start, time '00:00');
  local_end := CASE WHEN p_end IS NULL OR p_end = time '00:00' THEN (p_date + 1)::timestamp ELSE p_date + p_end END;
  a := local_start AT TIME ZONE 'Europe/Paris';
  b := local_end AT TIME ZONE 'Europe/Paris';
  -- Refuser les heures inexistantes du passage à l'heure d'été.
  IF b <= a OR b <= now() OR a AT TIME ZONE 'Europe/Paris' <> local_start
     OR b AT TIME ZONE 'Europe/Paris' <> local_end THEN
    RAISE EXCEPTION 'Choisis une plage valide qui ne soit pas déjà terminée.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.blade_provider_unavailability(provider_id, starts_at, ends_at, note)
    VALUES (pid, a, b, nullif(btrim(p_note), '')) RETURNING id INTO new_id;
  RETURN new_id;
END $$;
REVOKE ALL ON FUNCTION public.blade_add_unavailability(date,time,time,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_add_unavailability(date,time,time,text) TO authenticated;

CREATE FUNCTION public.blade_remove_unavailability(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  pid uuid := public.blade_my_provider_id();
BEGIN
  IF pid IS NULL OR public.blade_owns_provider(pid) IS NOT TRUE THEN
    RAISE EXCEPTION 'Compte prestataire non actif' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.blade_provider_unavailability WHERE id = p_id AND provider_id = pid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Indisponibilité introuvable' USING ERRCODE = '42501'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.blade_remove_unavailability(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_remove_unavailability(uuid) TO authenticated;

CREATE FUNCTION public.blade_public_busy(p_provider uuid, p_from date, p_to date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  -- Même destinataire que LCS_PROVIDER_USER dans _shared/slot-requests.ts.
  lcs uuid := (SELECT id FROM public.blade_providers
    WHERE user_id = 'da0b2f45-1ee1-441e-a06d-3bd046615ca8' AND status = 'active');
  pid uuid := coalesce(p_provider, lcs);
  legacy boolean;
  lo timestamptz;
  hi timestamptz;
  busy jsonb;
  days jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
     OR p_to < p_from OR p_to - p_from >= 62 THEN
    RAISE EXCEPTION 'Choisis une période de 1 à 62 jours.' USING ERRCODE = '22023';
  END IF;
  -- Seul LCS a le calendrier des demandes : on n'expose pas l'emploi du temps des autres pros.
  IF pid IS NULL OR pid IS DISTINCT FROM lcs THEN
    RAISE EXCEPTION 'Prestataire indisponible' USING ERRCODE = '42501';
  END IF;
  SELECT public.has_role(p.user_id, 'superadmin') INTO legacy FROM public.blade_providers p WHERE p.id = pid;
  lo := p_from::timestamp AT TIME ZONE 'Europe/Paris';
  hi := (p_to + 1)::timestamp AT TIME ZONE 'Europe/Paris';

  -- Intervalles semi-ouverts, bornés aux jours demandés, sans distinction de provenance.
  WITH appointments AS (
    SELECT (b.appointment_date + b.appointment_time) AT TIME ZONE 'Europe/Paris' AS a,
           make_interval(mins => coalesce(nullif(s.duration_minutes, 0), 30)) AS duration
    FROM public.bookings b LEFT JOIN public.services s ON s.id = b.service_id AND s.provider_id = pid
    WHERE b.provider_id = pid AND b.status <> 'cancelled' AND b.appointment_date BETWEEN p_from - 1 AND p_to
  ), occupied AS (
    SELECT starts_at AS a, ends_at AS b FROM public.blade_provider_unavailability WHERE provider_id = pid
    UNION ALL SELECT a, a + duration FROM appointments
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('starts_at', greatest(a, lo), 'ends_at', least(b, hi))
           ORDER BY a, b), '[]'::jsonb) INTO busy FROM occupied WHERE a < hi AND b > lo;

  -- slotsForDate : les exceptions horaires remplacent toute la semaine type pour le jour.
  -- Une fermeture par mode prime ensuite. Déplier "both" pour garder un seul mode par plage.
  WITH dates AS (
    SELECT p_from + i AS d FROM generate_series(0, p_to - p_from) i
  ), weekly AS (
    SELECT day_of_week, start_time, end_time, mode FROM public.calendar_settings WHERE legacy AND is_available
    UNION ALL SELECT day_of_week, start_time, end_time, mode FROM public.blade_provider_hours
      WHERE NOT legacy AND provider_id = pid
  ), exceptions AS (
    SELECT date, start_time, end_time, mode, is_available FROM public.date_overrides
      WHERE legacy AND date BETWEEN p_from AND p_to
    UNION ALL SELECT date, start_time, end_time, mode, is_available FROM public.blade_provider_date_overrides
      WHERE NOT legacy AND provider_id = pid AND date BETWEEN p_from AND p_to
  ), timed AS (
    SELECT date AS d, start_time, end_time, mode FROM exceptions
      WHERE is_available AND start_time IS NOT NULL AND end_time IS NOT NULL
  ), openings AS (
    SELECT d, start_time, end_time, mode FROM timed
    UNION ALL SELECT x.d, w.start_time, w.end_time, w.mode FROM dates x
      JOIN weekly w ON w.day_of_week = extract(dow FROM x.d)
      WHERE NOT EXISTS (SELECT 1 FROM timed t WHERE t.d = x.d)
  ), ranges AS (
    SELECT DISTINCT o.d, o.start_time, o.end_time, m.mode FROM openings o
      JOIN (VALUES ('domicile'), ('deplacement')) m(mode) ON o.mode IN ('both', m.mode)
      WHERE NOT EXISTS (SELECT 1 FROM exceptions e WHERE e.date = o.d AND NOT e.is_available
                        AND e.start_time IS NULL AND e.mode IN ('both', m.mode))
  )
  SELECT jsonb_agg(jsonb_build_object('date', x.d, 'ranges', coalesce((
    SELECT jsonb_agg(jsonb_build_object('start', to_char(r.start_time, 'HH24:MI'),
      'end', to_char(r.end_time, 'HH24:MI'), 'mode', r.mode) ORDER BY r.start_time, r.end_time, r.mode)
    FROM ranges r WHERE r.d = x.d
  ), '[]'::jsonb)) ORDER BY x.d) INTO days FROM dates x;
  RETURN jsonb_build_object('busy', busy, 'days', days);
END $$;
REVOKE ALL ON FUNCTION public.blade_public_busy(uuid,date,date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_public_busy(uuid,date,date) TO anon, authenticated, service_role;

COMMIT;
