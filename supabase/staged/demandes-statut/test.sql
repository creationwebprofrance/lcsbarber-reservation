-- Exécuter tout le fichier dans une base de test avec un compte admin.
-- Les deux scripts sont inclus sans leurs bornes de transaction.
BEGIN;

INSERT INTO public.slot_requests(id,user_id,client_name,client_email,mode,requested_date,requested_time)
VALUES ('10000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001',
        'Test', 'test@example.invalid', 'domicile', current_date, '10:00');


DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slot_requests'
    AND policyname = 'Admin reads slot requests' AND cmd = 'SELECT'
    AND roles = '{authenticated}' AND replace(qual, 'public.', '') = 'has_role(auth.uid(), ''admin''::app_role)'
  ) OR EXISTS (
    SELECT FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'slot_requests'
    AND column_name ~ '^(status|pro_note|client_reply|decided_at|completed_at)(_retire)?$'
  ) THEN
    RAISE EXCEPTION 'Vérifier la politique et les colonnes des demandes de créneau';
  END IF;
END;
$guard$;

ALTER TABLE public.slot_requests
  ADD COLUMN status text NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'refused', 'info_requested', 'completed')),
  ADD COLUMN pro_note text CHECK (char_length(pro_note) BETWEEN 1 AND 500),
  ADD COLUMN client_reply text CHECK (char_length(client_reply) BETWEEN 3 AND 1000),
  ADD COLUMN decided_at timestamptz,
  ADD COLUMN completed_at timestamptz,
  ADD CONSTRAINT slot_requests_question_check CHECK (
    status NOT IN ('info_requested', 'completed')
    OR (pro_note IS NOT NULL AND char_length(pro_note) >= 3)
  ),
  ADD CONSTRAINT slot_requests_answer_check CHECK (
    status <> 'completed' OR client_reply IS NOT NULL
  );

CREATE FUNCTION public.blade_slot_request_decide(p_id uuid, p_action text, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  note text;
BEGIN
  -- Même condition que « Admin reads slot requests » (20261112182832).
  IF public.has_role(auth.uid(), 'admin') IS NOT TRUE THEN
    RAISE EXCEPTION 'Action non autorisée' USING ERRCODE = '42501';
  END IF;
  note := nullif(regexp_replace(p_note, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  IF p_action IS NULL OR p_action NOT IN ('refuse', 'ask_info')
     OR char_length(note) > 500
     OR (p_action = 'ask_info' AND coalesce(char_length(note), 0) < 3) THEN
    RAISE EXCEPTION 'Action ou message invalide' USING ERRCODE = '22023';
  END IF;

  UPDATE public.slot_requests
  SET status = CASE p_action WHEN 'refuse' THEN 'refused' ELSE 'info_requested' END,
      pro_note = note, decided_at = now()  -- la réponse précédente du client est conservée
  WHERE id = p_id AND status IN ('open', 'completed');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demande indisponible' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION public.blade_my_slot_request(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT jsonb_build_object(
    'requested_date', requested_date, 'requested_time', requested_time,
    'mode', mode, 'message', message, 'status', status,
    'pro_note', pro_note, 'client_reply', client_reply
  )
  FROM public.slot_requests
  WHERE id = p_id AND user_id = auth.uid();
$$;

CREATE FUNCTION public.blade_slot_request_complete(p_id uuid, p_reply text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  reply text := regexp_replace(p_reply, '^[[:space:]]+|[[:space:]]+$', '', 'g');
BEGIN
  IF reply IS NULL OR char_length(reply) NOT BETWEEN 3 AND 1000 THEN
    RAISE EXCEPTION 'Réponse attendue entre 3 et 1 000 caractères' USING ERRCODE = '22023';
  END IF;

  UPDATE public.slot_requests
  SET status = 'completed', client_reply = reply, completed_at = now()
  WHERE id = p_id AND user_id = auth.uid() AND status = 'info_requested';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demande indisponible' USING ERRCODE = '42501';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.blade_slot_request_decide(uuid,text,text),
  public.blade_my_slot_request(uuid), public.blade_slot_request_complete(uuid,text)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.blade_slot_request_decide(uuid,text,text),
  public.blade_my_slot_request(uuid), public.blade_slot_request_complete(uuid,text)
  TO authenticated;


DO $test$
DECLARE
  rid uuid := '10000000-0000-4000-8000-000000000001';
  owner_id uuid := '20000000-0000-4000-8000-000000000001';
  admin_id uuid := (SELECT user_id FROM public.user_roles WHERE role = 'admin' LIMIT 1);
  fn regprocedure;
  bad text;
  result jsonb;
BEGIN
  IF admin_id IS NULL THEN RAISE EXCEPTION 'Compte admin requis'; END IF;
  FOREACH fn IN ARRAY ARRAY[
    'public.blade_slot_request_decide(uuid,text,text)'::regprocedure,
    'public.blade_my_slot_request(uuid)'::regprocedure,
    'public.blade_slot_request_complete(uuid,text)'::regprocedure
  ] LOOP
    IF has_function_privilege('anon',fn,'execute')
      OR has_function_privilege('service_role',fn,'execute')
      OR NOT has_function_privilege('authenticated',fn,'execute') THEN
      RAISE EXCEPTION 'Droits RPC invalides pour %', fn;
    END IF;
  END LOOP;
  IF (SELECT status FROM public.slot_requests WHERE id = rid) IS DISTINCT FROM 'open'
    THEN RAISE EXCEPTION 'La demande existante doit rester ouverte'; END IF;
  BEGIN
    UPDATE public.slot_requests SET status = 'autre' WHERE id = rid;
    RAISE EXCEPTION 'Statut inconnu accepté';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.slot_requests SET pro_note = repeat('a',501) WHERE id = rid;
    RAISE EXCEPTION 'Note trop longue acceptée';
  EXCEPTION WHEN check_violation THEN NULL; END;
  BEGIN
    UPDATE public.slot_requests SET client_reply = 'ab' WHERE id = rid;
    RAISE EXCEPTION 'Réponse trop courte acceptée';
  EXCEPTION WHEN check_violation THEN NULL; END;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', owner_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF EXISTS (SELECT FROM public.slot_requests WHERE id = rid)
    THEN RAISE EXCEPTION 'Lecture directe client'; END IF;
  BEGIN
    PERFORM public.blade_slot_request_decide(rid,'refuse',NULL);
    RAISE EXCEPTION 'Décision client acceptée';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.blade_slot_request_complete(rid,'Avant la question');
    RAISE EXCEPTION 'Réponse anticipée acceptée';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF NOT EXISTS (SELECT FROM public.slot_requests WHERE id = rid)
    THEN RAISE EXCEPTION 'Lecture admin refusée'; END IF;
  FOREACH bad IN ARRAY ARRAY[NULL,'   ',' ab ',repeat('a',501)] LOOP
    BEGIN
      PERFORM public.blade_slot_request_decide(rid,'ask_info',bad);
      RAISE EXCEPTION 'Question invalide acceptée';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END LOOP;
  BEGIN
    PERFORM public.blade_slot_request_decide(rid,'autre','Test');
    RAISE EXCEPTION 'Action inconnue acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  PERFORM public.blade_slot_request_decide(rid,'ask_info',' Où ? ');
  RESET ROLE;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF public.blade_my_slot_request(rid) IS NOT NULL THEN RAISE EXCEPTION 'Lecture par un tiers'; END IF;
  BEGIN
    PERFORM public.blade_slot_request_complete(rid,'Réponse tierce');
    RAISE EXCEPTION 'Réponse par un tiers';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', owner_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  result := public.blade_my_slot_request(rid);
  IF result IS DISTINCT FROM jsonb_build_object('requested_date', current_date, 'requested_time', time '10:00',
      'mode','domicile','message','','status','info_requested','pro_note','Où ?','client_reply',NULL)
    THEN RAISE EXCEPTION 'Contenu client incorrect'; END IF;
  FOREACH bad IN ARRAY ARRAY[NULL,'   ',' ab ',repeat('a',1001)] LOOP
    BEGIN
      PERFORM public.blade_slot_request_complete(rid,bad);
      RAISE EXCEPTION 'Réponse invalide acceptée';
    EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
  END LOOP;
  PERFORM public.blade_slot_request_complete(rid,' Ici ');
  BEGIN
    PERFORM public.blade_slot_request_complete(rid,'Doublon');
    RAISE EXCEPTION 'Double réponse acceptée';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims', json_build_object('sub', admin_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  IF NOT EXISTS (SELECT FROM public.slot_requests WHERE id = rid AND status = 'completed'
      AND client_reply = 'Ici' AND decided_at IS NOT NULL AND completed_at IS NOT NULL)
    THEN RAISE EXCEPTION 'Réponse non enregistrée'; END IF;
  PERFORM public.blade_slot_request_decide(rid,'refuse',NULL);
  IF NOT EXISTS (SELECT FROM public.slot_requests WHERE id = rid AND status = 'refused' AND pro_note IS NULL)
    THEN RAISE EXCEPTION 'Refus sans motif incorrect'; END IF;
  BEGIN
    PERFORM public.blade_slot_request_decide(rid,'ask_info','Encore ?');
    RAISE EXCEPTION 'Refus écrasé';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;
END;
$test$;


REVOKE ALL ON FUNCTION public.blade_slot_request_decide(uuid,text,text),
  public.blade_my_slot_request(uuid), public.blade_slot_request_complete(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.blade_slot_request_decide(uuid,text,text) RENAME TO blade_slot_request_decide_retire;
ALTER FUNCTION public.blade_my_slot_request(uuid) RENAME TO blade_my_slot_request_retire;
ALTER FUNCTION public.blade_slot_request_complete(uuid,text) RENAME TO blade_slot_request_complete_retire;

ALTER TABLE public.slot_requests RENAME COLUMN status TO status_retire;
ALTER TABLE public.slot_requests RENAME COLUMN pro_note TO pro_note_retire;
ALTER TABLE public.slot_requests RENAME COLUMN client_reply TO client_reply_retire;
ALTER TABLE public.slot_requests RENAME COLUMN decided_at TO decided_at_retire;
ALTER TABLE public.slot_requests RENAME COLUMN completed_at TO completed_at_retire;


DO $check$
BEGIN
  IF to_regprocedure('public.blade_slot_request_decide(uuid,text,text)') IS NOT NULL
    OR to_regprocedure('public.blade_my_slot_request(uuid)') IS NOT NULL
    OR to_regprocedure('public.blade_slot_request_complete(uuid,text)') IS NOT NULL
    OR NOT EXISTS (SELECT FROM public.slot_requests WHERE id = '10000000-0000-4000-8000-000000000001'
      AND status_retire = 'refused' AND client_reply_retire = 'Ici')
  THEN RAISE EXCEPTION 'Retour arrière incorrect'; END IF;
END;
$check$;

ROLLBACK;
