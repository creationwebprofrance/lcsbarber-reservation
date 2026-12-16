-- Revenir d'abord aux versions précédentes des fonctions Edge et du front.
-- Les notes et les plages restent récupérables, hors accès des rôles de l'application.
-- Contrôle préalable (zéro ligne attendu) :
-- SELECT n FROM unnest(ARRAY['blade_provider_unavailability_retire','blade_provider_unavailability_pkey_retire',
--   'blade_unavailability_period_retire']) n WHERE to_regclass('public.' || n) IS NOT NULL
-- UNION ALL SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
-- AND proname ~ '^blade_(public_busy|my_unavailability|add_unavailability|remove_unavailability)_retire$';

BEGIN;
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

COMMIT;
