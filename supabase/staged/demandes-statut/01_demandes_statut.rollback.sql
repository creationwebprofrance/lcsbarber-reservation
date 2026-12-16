-- Après retour à l'ancien front et à l'ancienne fonction blade-notify.
-- Les valeurs et les fonctions restent récupérables sous le suffixe _retire.
BEGIN;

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

COMMIT;
