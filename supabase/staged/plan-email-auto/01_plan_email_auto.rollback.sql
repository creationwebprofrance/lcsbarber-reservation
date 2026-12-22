-- Arrête l'envoi automatique. La table d'historique est renommée, pas supprimée.
BEGIN;
SET LOCAL lock_timeout = '5s';
SELECT cron.unschedule('blade-plan-notices');
DROP FUNCTION public.blade_plan_notice_sent(uuid, text, timestamptz);
DROP FUNCTION public.blade_claim_plan_notices(integer);
DROP FUNCTION public.blade_plan_notices_due();
ALTER TABLE public.blade_plan_notices RENAME CONSTRAINT blade_plan_notices_pkey TO blade_plan_notices_rb_pkey;
ALTER TABLE public.blade_plan_notices RENAME TO blade_plan_notices_rollback;
COMMIT;
