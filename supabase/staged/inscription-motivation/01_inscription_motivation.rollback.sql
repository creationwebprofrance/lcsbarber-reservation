-- Retour arrière de 01_inscription_motivation.sql.
-- Règle de Dédale : jamais de DROP COLUMN ; les colonnes sont renommées « _retire » (réponses conservées).
BEGIN;
DROP FUNCTION IF EXISTS public.blade_admin_signup_answers();
DROP FUNCTION IF EXISTS public.blade_save_signup_answers(text, text);
ALTER TABLE public.blade_providers RENAME CONSTRAINT blade_providers_signup_previous_method_check TO blade_providers_signup_previous_method_retire_check;
ALTER TABLE public.blade_providers RENAME CONSTRAINT blade_providers_signup_switch_reason_check TO blade_providers_signup_switch_reason_retire_check;
ALTER TABLE public.blade_providers RENAME COLUMN signup_previous_method TO signup_previous_method_retire;
ALTER TABLE public.blade_providers RENAME COLUMN signup_switch_reason TO signup_switch_reason_retire;
COMMIT;
