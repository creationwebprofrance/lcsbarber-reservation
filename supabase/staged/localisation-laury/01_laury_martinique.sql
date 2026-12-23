-- Laury locks (demande du propriétaire, 2026-12-23) : Saint-Joseph est en Martinique (97212), pas dans la Manche.
-- APPLIQUÉE le 2026-12-23. Une seule fiche touchée ; toute valeur inattendue annule la transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE pid uuid := 'df5ed348-4f77-4697-aa7e-ec0453b15684'; n int;
BEGIN
  UPDATE public.blade_provider_pages SET city = 'Saint-Joseph (Martinique) 97212' WHERE provider_id = pid AND city = 'Saint-Joseph';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Ville inattendue (% ligne)', n; END IF;
  UPDATE public.blade_public_profiles SET zone = 'Martinique' WHERE provider_id = pid AND zone = 'Île-de-France';
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 1 THEN RAISE EXCEPTION 'Zone inattendue (% ligne)', n; END IF;
END $$;
COMMIT;
