-- Base de test uniquement, avec le compte LCS. Les deux scripts sont intégrés sans leur BEGIN/COMMIT.
BEGIN;
-- Relances manuelles des profils incomplets. À appliquer avant blade-notify et le front.
-- Risques : double envoi et exposition de coordonnées. Une réservation à l'issue
-- inconnue bloque 168 h. Seul le serveur reçoit le destinataire, jamais le journal.
-- Contrôle préalable (zéro ligne attendue, les créations refusent aussi les collisions)
-- SELECT 'Dépendance absente ou historique à restaurer'
-- WHERE to_regprocedure('public.blade_profile_checklist(uuid)') IS NULL
--    OR to_regprocedure('public.blade_lcs_provider_id()') IS NULL
--    OR to_regclass('public.blade_relance_optouts') IS NULL
--    OR to_regclass('public.blade_profile_reminders') IS NOT NULL
--    OR to_regclass('public.blade_profile_optouts') IS NOT NULL
--    OR to_regclass('public.blade_profile_reminders_retire') IS NOT NULL
--    OR to_regclass('public.blade_profile_optouts_retire') IS NOT NULL;

SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regclass('public.blade_profile_reminders_retire') IS NOT NULL
     OR to_regclass('public.blade_profile_optouts_retire') IS NOT NULL THEN
    RAISE EXCEPTION 'Restaurer le journal et les désinscriptions avant de reprendre les envois';
  END IF;
END
$guard$;

CREATE TABLE public.blade_profile_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  sent_by uuid NOT NULL,
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at timestamptz,
  failed_at timestamptz,
  missing jsonb NOT NULL,
  CHECK (sent_at IS NULL OR failed_at IS NULL)
);
CREATE INDEX blade_profile_reminders_provider_idx ON public.blade_profile_reminders(provider_id, sent_at DESC);
ALTER TABLE public.blade_profile_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_profile_reminders FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.blade_profile_reminders TO authenticated;
CREATE POLICY "Blade scoped profile reminders" ON public.blade_profile_reminders
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.blade_owns_provider(provider_id) OR public.is_superadmin()) WITH CHECK (false);
CREATE POLICY "Superadmin reads profile reminders" ON public.blade_profile_reminders
  FOR SELECT TO authenticated USING (public.is_superadmin());

-- Opposition spécifique au compte pro. Aucune lecture ou écriture directe.
CREATE TABLE public.blade_profile_optouts (
  provider_id uuid PRIMARY KEY REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.blade_profile_optouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_profile_optouts FROM PUBLIC, anon, authenticated, service_role;
CREATE POLICY "Blade scoped profile optouts" ON public.blade_profile_optouts
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.blade_owns_provider(provider_id)) WITH CHECK (public.blade_owns_provider(provider_id));

-- Les oppositions historiques auprès de LCS restent valables à adresse égale.
CREATE FUNCTION public.blade_profile_opted_out(p_provider uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.blade_profile_optouts o WHERE o.provider_id = p_provider)
      OR EXISTS (
        SELECT 1 FROM public.blade_relance_optouts o
        JOIN public.clients c ON c.id = o.client_id
        JOIN public.blade_providers p ON p.id = p_provider AND lower(trim(c.email)) = lower(trim(p.email))
        WHERE o.provider_id = public.blade_lcs_provider_id()
      )
$$;
REVOKE ALL ON FUNCTION public.blade_profile_opted_out(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.blade_stop_profile_reminders(p_check_only boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pid uuid;
BEGIN
  SELECT id INTO pid FROM public.blade_providers WHERE user_id = auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Compte prestataire requis' USING ERRCODE = '42501'; END IF;
  IF p_check_only IS NOT FALSE THEN RETURN public.blade_profile_opted_out(pid); END IF;
  PERFORM 1 FROM public.blade_providers WHERE id = pid AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Compte prestataire requis' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.blade_profile_optouts(provider_id) VALUES (pid) ON CONFLICT DO NOTHING;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.blade_stop_profile_reminders(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_stop_profile_reminders(boolean) TO authenticated;

-- Projection interne commune à la liste et à la réservation. Une zone suffit à la
-- présentation mais ne fournit pas de marqueur. La checklist décide seule de l'éligibilité.
CREATE FUNCTION public.blade_profile_reminder_targets(p_provider uuid)
RETURNS TABLE(provider_id uuid, name text, city text, missing jsonb, opted_out boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  WITH pros AS MATERIALIZED (
    SELECT p.id, p.display_name, public.blade_profile_checklist(p.id) AS checklist
    FROM public.blade_providers p
    WHERE p.status = 'active' AND (p_provider IS NULL OR p.id = p_provider)
  )
  SELECT p.id, coalesce(nullif(trim(p.display_name), ''), CASE WHEN pp.active THEN nullif(trim(pp.name), '') END, 'Professionnel'),
         coalesce(nullif(trim(pg.city), ''), CASE WHEN pp.active THEN nullif(trim(pp.city), '') END),
         jsonb_build_object(
           'logo', NOT (p.checklist->>'logo')::boolean,
           'bio', nullif(trim(pg.bio), '') IS NULL,
           'city', coalesce(nullif(trim(pg.city), ''), CASE WHEN pp.active THEN nullif(trim(pp.city), '') END) IS NULL,
           'zone', nullif(trim(pp.zone), '') IS NULL,
           'services', NOT (p.checklist->>'services')::boolean,
           'photos', (p.checklist->>'gallery_count')::integer
         ),
         public.blade_profile_opted_out(p.id)
  FROM pros p
  LEFT JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
  LEFT JOIN public.blade_public_profiles pp ON pp.provider_id = p.id
  WHERE (p.checklist->>'complete')::boolean IS FALSE
$$;
REVOKE ALL ON FUNCTION public.blade_profile_reminder_targets(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.blade_incomplete_profiles() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(to_jsonb(t) || to_jsonb(history) ORDER BY t.name, t.provider_id), '[]'::jsonb)
    FROM public.blade_profile_reminder_targets(NULL) t
    CROSS JOIN LATERAL (
      SELECT max(r.sent_at) AS last_sent_at, count(r.sent_at) AS reminder_count,
             count(*) FILTER (WHERE r.sent_at IS NULL AND r.failed_at IS NULL
                              AND r.reserved_at > statement_timestamp() - interval '168 hours') > 0 AS pending
      FROM public.blade_profile_reminders r WHERE r.provider_id = t.provider_id
    ) history
  );
END $$;
REVOKE ALL ON FUNCTION public.blade_incomplete_profiles() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_incomplete_profiles() TO authenticated;

-- p_sender vient du JWT vérifié par blade-notify. Le verrou de ligne sérialise
-- deux réservations concurrentes et l'opposition du titulaire du compte.
CREATE FUNCTION public.blade_reserve_profile_reminder(p_provider uuid, p_sender uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE recipient text; target record; reservation uuid; cutoff timestamptz; blocked text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_sender AND role = 'superadmin') THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  SELECT nullif(trim(p.email), '') INTO recipient
    FROM public.blade_providers p WHERE p.id = p_provider AND p.status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('reason', 'ineligible'); END IF;
  SELECT * INTO target FROM public.blade_profile_reminder_targets(p_provider);
  IF NOT FOUND THEN RETURN jsonb_build_object('reason', 'ineligible'); END IF;
  IF target.opted_out THEN RETURN jsonb_build_object('reason', 'opted_out'); END IF;
  IF recipient IS NULL THEN RETURN jsonb_build_object('reason', 'no_email'); END IF;
  cutoff := clock_timestamp() - interval '168 hours';
  -- Un seul instantané, même si un envoi est confirmé pendant la lecture.
  SELECT CASE WHEN r.sent_at IS NULL THEN 'pending' ELSE 'cooldown' END INTO blocked
    FROM public.blade_profile_reminders r
    WHERE r.provider_id = p_provider AND (r.sent_at > cutoff OR
      (r.sent_at IS NULL AND r.failed_at IS NULL AND r.reserved_at > cutoff))
    LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('reason', blocked); END IF;
  INSERT INTO public.blade_profile_reminders(provider_id, sent_by, missing)
    VALUES (p_provider, p_sender, target.missing) RETURNING id INTO reservation;
  RETURN jsonb_build_object('id', reservation, 'email', recipient, 'missing', target.missing);
END $$;
REVOKE ALL ON FUNCTION public.blade_reserve_profile_reminder(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_reserve_profile_reminder(uuid, uuid) TO service_role;

CREATE FUNCTION public.blade_finish_profile_reminder(p_id uuid, p_sent boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.blade_profile_reminders
    SET sent_at = CASE WHEN p_sent THEN clock_timestamp() END,
        failed_at = CASE WHEN NOT p_sent THEN clock_timestamp() END
    WHERE id = p_id AND p_sent IS NOT NULL AND sent_at IS NULL AND failed_at IS NULL;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.blade_finish_profile_reminder(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_finish_profile_reminder(uuid, boolean) TO service_role;

DO $test$
DECLARE
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); inactive uuid := gen_random_uuid();
  owner_a uuid := gen_random_uuid(); owner_b uuid := gen_random_uuid();
  client_b uuid := gen_random_uuid(); lcs uuid := public.blade_lcs_provider_id();
  admin_id uuid; result jsonb; rid uuid; actor uuid;
BEGIN
  SELECT user_id INTO STRICT admin_id FROM public.blade_providers WHERE id = lcs;
  IF has_table_privilege('anon', 'public.blade_profile_reminders', 'SELECT')
     OR has_table_privilege('authenticated', 'public.blade_profile_reminders', 'INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.blade_profile_optouts', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_function_privilege('anon', 'public.blade_incomplete_profiles()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.blade_stop_profile_reminders(boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.blade_profile_reminder_targets(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.blade_profile_opted_out(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.blade_reserve_profile_reminder(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.blade_finish_profile_reminder(uuid,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Droits excessifs';
  END IF;

  INSERT INTO public.blade_providers(id,user_id,display_name,status,email) VALUES
    (a,owner_a,'Salon A','active',a::text || '@example.invalid'),
    (b,owner_b,'Salon B','active',b::text || '@example.invalid'),
    (inactive,gen_random_uuid(),'Salon suspendu','suspended',NULL);
  INSERT INTO public.clients(id, provider_id, name, email) VALUES (client_b, lcs, 'Test B', upper(b::text) || '@example.invalid');
  INSERT INTO public.blade_relance_optouts(provider_id,client_id) VALUES (lcs,client_b);

  SET LOCAL ROLE service_role;
  BEGIN
    PERFORM public.blade_reserve_profile_reminder(a,owner_a);
    RAISE EXCEPTION 'Expéditeur non autorisé accepté';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF (public.blade_reserve_profile_reminder(inactive,admin_id)->>'reason') IS DISTINCT FROM 'ineligible'
     OR (public.blade_reserve_profile_reminder(lcs,admin_id)->>'reason') IS DISTINCT FROM 'ineligible'
     OR (public.blade_reserve_profile_reminder(b,admin_id)->>'reason') IS DISTINCT FROM 'opted_out' THEN
    RAISE EXCEPTION 'Statut, exemption ou opposition LCS ignorés';
  END IF;
  result := public.blade_reserve_profile_reminder(a,admin_id);
  rid := (result->>'id')::uuid;
  IF rid IS NULL OR result->'missing' IS DISTINCT FROM
    '{"logo":true,"bio":true,"city":true,"zone":true,"services":true,"photos":0}'::jsonb THEN
    RAISE EXCEPTION 'Réservation ou éléments manquants incorrects';
  END IF;
  IF (public.blade_reserve_profile_reminder(a,admin_id)->>'reason') IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Seconde réservation acceptée';
  END IF;
  IF NOT public.blade_finish_profile_reminder(rid,false) THEN RAISE EXCEPTION 'Échec non enregistré'; END IF;
  rid := (public.blade_reserve_profile_reminder(a,admin_id)->>'id')::uuid;
  IF rid IS NULL OR NOT public.blade_finish_profile_reminder(rid,true) THEN RAISE EXCEPTION 'Nouvel essai impossible'; END IF;
  IF public.blade_finish_profile_reminder(rid,false) THEN RAISE EXCEPTION 'État final modifiable'; END IF;
  IF (public.blade_reserve_profile_reminder(a,admin_id)->>'reason') IS DISTINCT FROM 'cooldown' THEN
    RAISE EXCEPTION 'Délai non respecté';
  END IF;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims', json_build_object('sub',admin_id,'role','authenticated')::text,true);
  SET LOCAL ROLE authenticated;
  SELECT x INTO STRICT result FROM jsonb_array_elements(public.blade_incomplete_profiles()) x WHERE x->>'provider_id' = a::text;
  IF result ?| ARRAY['email','phone'] OR result->>'last_sent_at' IS NULL OR result->>'reminder_count' IS DISTINCT FROM '1'
     OR (SELECT count(*) FROM public.blade_profile_reminders WHERE provider_id = a) <> 2 THEN
    RAISE EXCEPTION 'Liste superadmin ou journal incorrect';
  END IF;
  RESET ROLE;
  UPDATE public.blade_profile_reminders SET sent_at = clock_timestamp() - interval '168 hours' WHERE id = rid;
  IF public.blade_reserve_profile_reminder(a,admin_id)->>'id' IS NULL THEN RAISE EXCEPTION 'Relance bloquée après 168 h'; END IF;

  FOREACH actor IN ARRAY ARRAY[owner_a,owner_b] LOOP
    PERFORM set_config('request.jwt.claims', json_build_object('sub',actor,'role','authenticated')::text,true);
    SET LOCAL ROLE authenticated;
    IF EXISTS (SELECT 1 FROM public.blade_profile_reminders) THEN RAISE EXCEPTION 'Journal exposé'; END IF;
    BEGIN
      PERFORM public.blade_incomplete_profiles();
      RAISE EXCEPTION 'Liste exposée';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    IF public.blade_stop_profile_reminders(true) IS DISTINCT FROM (actor = owner_b) THEN
      RAISE EXCEPTION 'État de désinscription incorrect';
    END IF;
    IF actor = owner_a THEN PERFORM public.blade_stop_profile_reminders(); END IF;
    RESET ROLE;
  END LOOP;
  IF (public.blade_reserve_profile_reminder(a,admin_id)->>'reason') IS DISTINCT FROM 'opted_out'
     OR EXISTS (SELECT 1 FROM public.blade_profile_optouts WHERE provider_id = b) THEN
    RAISE EXCEPTION 'Opposition pro mal attribuée';
  END IF;
END
$test$;

-- Revenir d'abord à l'ancienne fonction blade-notify et au front précédent.
-- Les RPC dédiées disparaissent. Les deux tables restent sous RLS, sans droit
-- applicatif et sous nom réservé pour conserver l'historique et les oppositions.
-- Contrôle préalable (zéro ligne attendue)
-- SELECT 'Archive déjà présente' WHERE to_regclass('public.blade_profile_reminders_retire') IS NOT NULL
--    OR to_regclass('public.blade_profile_optouts_retire') IS NOT NULL;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.blade_finish_profile_reminder(uuid, boolean);
DROP FUNCTION public.blade_reserve_profile_reminder(uuid, uuid);
DROP FUNCTION public.blade_incomplete_profiles();
DROP FUNCTION public.blade_profile_reminder_targets(uuid);
DROP FUNCTION public.blade_stop_profile_reminders(boolean);
DROP FUNCTION public.blade_profile_opted_out(uuid);

REVOKE ALL ON public.blade_profile_reminders, public.blade_profile_optouts FROM PUBLIC, anon, authenticated, service_role;
ALTER TABLE public.blade_profile_reminders RENAME TO blade_profile_reminders_retire;
ALTER TABLE public.blade_profile_optouts RENAME TO blade_profile_optouts_retire;

DO $result$
BEGIN
  IF to_regprocedure('public.blade_incomplete_profiles()') IS NOT NULL
     OR to_regprocedure('public.blade_reserve_profile_reminder(uuid,uuid)') IS NOT NULL
     OR has_table_privilege('authenticated', 'public.blade_profile_reminders_retire', 'SELECT')
     OR NOT EXISTS (SELECT 1 FROM public.blade_profile_reminders_retire WHERE sent_at IS NOT NULL)
     OR NOT EXISTS (SELECT 1 FROM public.blade_profile_optouts_retire) THEN
    RAISE EXCEPTION 'Retour arrière incomplet';
  END IF;
  RAISE EXCEPTION 'RESULTATS : contrôles et retour arrière réussis, transaction annulée';
END
$result$;
ROLLBACK;
