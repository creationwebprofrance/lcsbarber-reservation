BEGIN;
UPDATE public.blade_provider_pages SET city = 'Saint-Joseph' WHERE provider_id = 'df5ed348-4f77-4697-aa7e-ec0453b15684' AND city = 'Saint-Joseph (Martinique) 97212';
UPDATE public.blade_public_profiles SET zone = 'Île-de-France' WHERE provider_id = 'df5ed348-4f77-4697-aa7e-ec0453b15684' AND zone = 'Martinique';
COMMIT;
