-- Revenir d'abord à l'ancienne fonction blade-notify et au front précédent.
-- Les RPC dédiées disparaissent. Les deux tables restent sous RLS, sans droit
-- applicatif et sous nom réservé pour conserver l'historique et les oppositions.
-- Contrôle préalable (zéro ligne attendue)
-- SELECT 'Archive déjà présente' WHERE to_regclass('public.blade_profile_reminders_retire') IS NOT NULL
--    OR to_regclass('public.blade_profile_optouts_retire') IS NOT NULL;
BEGIN;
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
COMMIT;
