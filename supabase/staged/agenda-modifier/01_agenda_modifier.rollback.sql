-- Retirer d'abord les appels applicatifs. Les modifications passées restent acquises.
-- Le journal archivé garde ses clés étrangères et leurs suppressions en cascade.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.blade_claim_booking_change(uuid,uuid);
DROP FUNCTION public.blade_pro_update_booking(uuid,uuid,date,time,integer,numeric,text,text,text);
DROP FUNCTION public.blade_update_unavailability(uuid,date,time,time,text);
ALTER TABLE public.blade_booking_changes RENAME TO blade_booking_changes_retire;
NOTIFY pgrst, 'reload schema';
COMMIT;
