-- BLADE : suivre les demandes de créneau sans ouvrir la table aux clients.
-- Avant blade-notify et le front. Le verrou ALTER TABLE peut suspendre les créations.
-- Contrôle préalable (zéro ligne attendue). Une colonne _retire bloque
-- la réinstallation jusqu'à examen des anciennes valeurs.
-- SELECT 1 WHERE NOT EXISTS (
--   SELECT FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slot_requests'
--   AND policyname = 'Admin reads slot requests' AND cmd = 'SELECT'
--   AND roles = '{authenticated}' AND replace(qual, 'public.', '') = 'has_role(auth.uid(), ''admin''::app_role)')
-- OR EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
--   AND table_name = 'slot_requests'
--   AND column_name ~ '^(status|pro_note|client_reply|decided_at|completed_at)(_retire)?$');

BEGIN;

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

COMMIT;
