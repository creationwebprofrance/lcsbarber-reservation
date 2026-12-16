-- Test autonome en transaction annulée. Inclut les deux scripts sans leurs délimiteurs.

BEGIN;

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

-- Hypothèse : une copie de la base avec le compte LCS actif. Tiers fictif actif et non visible.
DO $checks$
DECLARE
  pid uuid;
  uid uuid := 'da0b2f45-1ee1-441e-a06d-3bd046615ca8';
  other_id uuid := gen_random_uuid();
  other_uid uuid := gen_random_uuid();
  f regprocedure;
  r text;
BEGIN
  SELECT id INTO STRICT pid FROM public.blade_providers WHERE user_id = uid AND status = 'active';
  INSERT INTO public.blade_providers (id, user_id, status, display_name, opt_searchable)
    VALUES (other_id, other_uid, 'active', 'Test indisponibilités', false);
  PERFORM set_config('test.other_uid', other_uid::text, true);
  PERFORM set_config('test.other_id', other_id::text, true);
  IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.blade_provider_unavailability'::regclass AND relrowsecurity)
     OR NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public'
       AND tablename = 'blade_provider_unavailability' AND permissive = 'RESTRICTIVE'
       AND policyname LIKE 'Blade scoped %' AND qual LIKE '%blade_owns_provider%') THEN
    RAISE EXCEPTION 'Isolation RLS manquante';
  END IF;
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_table_privilege(r, 'public.blade_provider_unavailability', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_any_column_privilege(r, 'public.blade_provider_unavailability', 'SELECT,INSERT,UPDATE') THEN
      RAISE EXCEPTION 'Accès direct pour %', r;
    END IF;
  END LOOP;
  IF has_column_privilege('service_role', 'public.blade_provider_unavailability', 'note', 'SELECT')
     OR NOT has_column_privilege('service_role', 'public.blade_provider_unavailability', 'starts_at', 'SELECT') THEN
    RAISE EXCEPTION 'Droits de lecture Edge incorrects';
  END IF;
  FOREACH f IN ARRAY ARRAY['public.blade_add_unavailability(date,time,time,text)'::regprocedure,
    'public.blade_remove_unavailability(uuid)'::regprocedure,'public.blade_my_unavailability()'::regprocedure] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('service_role', f, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'Droits incorrects pour %', f;
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_proc p, LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             WHERE p.pronamespace = 'public'::regnamespace AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
             AND p.proname IN ('blade_public_busy','blade_add_unavailability','blade_remove_unavailability','blade_my_unavailability')) THEN
    RAISE EXCEPTION 'Droit PUBLIC résiduel';
  END IF;
  BEGIN
    INSERT INTO public.blade_provider_unavailability(provider_id, starts_at, ends_at) VALUES (pid, now(), now());
    RAISE EXCEPTION 'Durée nulle acceptée';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.blade_provider_unavailability(provider_id, starts_at, ends_at)
      VALUES (pid, now(), now() + interval '745 hours');
    RAISE EXCEPTION 'Durée excessive acceptée';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    INSERT INTO public.blade_provider_unavailability(provider_id, starts_at, ends_at, note)
      VALUES (pid, now(), now() + interval '1 hour', repeat('x', 201));
    RAISE EXCEPTION 'Note trop longue acceptée';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', uid)::text, true);
END $checks$;

SET LOCAL ROLE authenticated;
DO $owner$
DECLARE
  d date := current_date + 7;
  k uuid;
BEGIN
  k := public.blade_add_unavailability(d, '10:00', '11:00', repeat('é', 200));
  PERFORM set_config('test.row_id', k::text, true);
  PERFORM public.blade_add_unavailability(d+1, NULL, NULL, NULL);
  IF NOT EXISTS (SELECT 1 FROM public.blade_my_unavailability()
                 WHERE id = k AND note = repeat('é', 200) AND starts_at AT TIME ZONE 'Europe/Paris' = d + time '10:00')
     OR NOT EXISTS (SELECT 1 FROM public.blade_my_unavailability()
                    WHERE starts_at AT TIME ZONE 'Europe/Paris' = (d+1)::timestamp
                      AND ends_at AT TIME ZONE 'Europe/Paris' = (d+2)::timestamp) THEN
    RAISE EXCEPTION 'Lecture propriétaire ou journée entière incorrecte';
  END IF;
  BEGIN
    PERFORM public.blade_add_unavailability(d, '12:00', '11:00', NULL);
    RAISE EXCEPTION 'Heures inversées acceptées';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM public.blade_add_unavailability(d, NULL, '11:00', NULL);
    RAISE EXCEPTION 'Heure manquante acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
END $owner$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $visitor$
DECLARE
  d date := current_date + 7;
  result jsonb := public.blade_public_busy(NULL, d, d + 61);
BEGIN
  IF result - 'days' - 'busy' <> '{}'::jsonb OR jsonb_array_length(result->'days') IS DISTINCT FROM 62
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(result->'busy') j
         WHERE (j->>'starts_at')::timestamptz AT TIME ZONE 'Europe/Paris' = d + time '10:00'
           AND (j->>'ends_at')::timestamptz AT TIME ZONE 'Europe/Paris' = d + time '11:00')
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(result->'busy') j WHERE j - 'starts_at' - 'ends_at' <> '{}'::jsonb)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(result->'days') j WHERE j - 'date' - 'ranges' <> '{}'::jsonb)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(result->'days') j, jsonb_array_elements(j->'ranges') x
                WHERE x - 'start' - 'end' - 'mode' <> '{}'::jsonb) THEN
    RAISE EXCEPTION 'Contrat public incorrect';
  END IF;
  BEGIN
    PERFORM public.blade_public_busy(NULL, d, d+62);
    RAISE EXCEPTION '63 jours acceptés';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  BEGIN
    PERFORM public.blade_public_busy(current_setting('test.other_id')::uuid, d, d);
    RAISE EXCEPTION 'Prestataire masqué visible';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.blade_add_unavailability(d, NULL, NULL, NULL);
    RAISE EXCEPTION 'Écriture anonyme autorisée';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $visitor$;
RESET ROLE;

SELECT set_config('request.jwt.claims', json_build_object('role', 'authenticated', 'sub', current_setting('test.other_uid'))::text, true);
SET LOCAL ROLE authenticated;
DO $other$
BEGIN
  IF EXISTS (SELECT 1 FROM public.blade_my_unavailability()) THEN RAISE EXCEPTION 'Lecture inter-prestataires'; END IF;
  BEGIN
    PERFORM public.blade_remove_unavailability(current_setting('test.row_id')::uuid);
    RAISE EXCEPTION 'Suppression inter-prestataires';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $other$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{"role":"authenticated","sub":"da0b2f45-1ee1-441e-a06d-3bd046615ca8"}', true);
SET LOCAL ROLE authenticated;
DO $remove$
BEGIN
  PERFORM public.blade_remove_unavailability(current_setting('test.row_id')::uuid);
  IF (SELECT count(*) FROM public.blade_my_unavailability()) <> 1 THEN RAISE EXCEPTION 'Suppression mal ciblée'; END IF;
END $remove$;
RESET ROLE;

-- Revenir d'abord aux versions précédentes des fonctions Edge et du front.
-- Les notes et les plages restent récupérables, hors accès des rôles de l'application.
-- Contrôle préalable (zéro ligne attendu) :
-- SELECT n FROM unnest(ARRAY['blade_provider_unavailability_retire','blade_provider_unavailability_pkey_retire',
--   'blade_unavailability_period_retire']) n WHERE to_regclass('public.' || n) IS NOT NULL
-- UNION ALL SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
-- AND proname ~ '^blade_(public_busy|my_unavailability|add_unavailability|remove_unavailability)_retire$';

SET LOCAL lock_timeout = '5s';

REVOKE ALL ON FUNCTION public.blade_public_busy(uuid,date,date),
  public.blade_my_unavailability(), public.blade_add_unavailability(date,time,time,text),
  public.blade_remove_unavailability(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE SELECT (provider_id, starts_at, ends_at) ON public.blade_provider_unavailability
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.blade_provider_unavailability FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.blade_public_busy(uuid,date,date) RENAME TO blade_public_busy_retire;
ALTER FUNCTION public.blade_my_unavailability() RENAME TO blade_my_unavailability_retire;
ALTER FUNCTION public.blade_add_unavailability(date,time,time,text) RENAME TO blade_add_unavailability_retire;
ALTER FUNCTION public.blade_remove_unavailability(uuid) RENAME TO blade_remove_unavailability_retire;
ALTER INDEX public.blade_provider_unavailability_pkey RENAME TO blade_provider_unavailability_pkey_retire;
ALTER INDEX public.blade_unavailability_period RENAME TO blade_unavailability_period_retire;
ALTER TABLE public.blade_provider_unavailability RENAME TO blade_provider_unavailability_retire;

DO $verify$
BEGIN
  IF to_regclass('public.blade_provider_unavailability') IS NOT NULL
     OR to_regclass('public.blade_provider_unavailability_pkey_retire') IS NULL
     OR to_regclass('public.blade_unavailability_period_retire') IS NULL
     OR (SELECT count(*) FROM public.blade_provider_unavailability_retire) <> 1
     OR EXISTS (SELECT 1 FROM pg_proc p CROSS JOIN (VALUES ('anon'), ('authenticated'), ('service_role')) r(name)
                WHERE p.pronamespace = 'public'::regnamespace
                AND p.proname ~ '^blade_(public_busy|my_unavailability|add_unavailability|remove_unavailability)_retire$'
                AND has_function_privilege(r.name, p.oid, 'EXECUTE'))
     OR has_any_column_privilege('service_role', 'public.blade_provider_unavailability_retire', 'SELECT') THEN
    RAISE EXCEPTION 'Retour arrière incomplet';
  END IF;
END $verify$;

ROLLBACK;
