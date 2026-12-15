-- Test en transaction annulée : applique le contenu réel de 01_inscription_motivation.sql (sans son BEGIN/COMMIT), vérifie les droits et refus, puis ROLLBACK.
BEGIN;
-- Inscription prestataire : deux questions posées avant validation par LCS Barber.
--   « Comment prenais-tu tes rendez-vous avant BLADE ? » et « Pourquoi as-tu décidé de changer ? »
-- Ajout seulement (aucune donnée existante modifiée). Retour arrière : 01_inscription_motivation.rollback.sql.

ALTER TABLE public.blade_providers
  ADD COLUMN IF NOT EXISTS signup_previous_method text,
  ADD COLUMN IF NOT EXISTS signup_switch_reason text;
ALTER TABLE public.blade_providers
  ADD CONSTRAINT blade_providers_signup_previous_method_check CHECK (signup_previous_method IS NULL OR char_length(signup_previous_method) BETWEEN 3 AND 600),
  ADD CONSTRAINT blade_providers_signup_switch_reason_check CHECK (signup_switch_reason IS NULL OR char_length(signup_switch_reason) BETWEEN 3 AND 600);

-- Le prestataire enregistre ses réponses tant que son inscription attend la validation.
CREATE FUNCTION public.blade_save_signup_answers(p_previous text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $fn$
DECLARE v_prev text := btrim(coalesce(p_previous, '')); v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise' USING ERRCODE = '42501'; END IF;
  IF char_length(v_prev) NOT BETWEEN 3 AND 600 THEN RAISE EXCEPTION 'Explique comment tu prenais tes rendez-vous (3 à 600 caractères).'; END IF;
  IF char_length(v_reason) NOT BETWEEN 3 AND 600 THEN RAISE EXCEPTION 'Explique pourquoi tu as décidé de changer (3 à 600 caractères).'; END IF;
  UPDATE public.blade_providers SET signup_previous_method = v_prev, signup_switch_reason = v_reason
   WHERE user_id = auth.uid() AND status = 'pending';
  IF NOT FOUND THEN RAISE EXCEPTION 'Aucune inscription en attente' USING ERRCODE = '42501'; END IF;
END
$fn$;
REVOKE ALL ON FUNCTION public.blade_save_signup_answers(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.blade_save_signup_answers(text, text) TO authenticated;

-- Lecture des réponses : superadmin (LCS Barber) uniquement.
CREATE FUNCTION public.blade_admin_signup_answers()
RETURNS TABLE(provider_id uuid, previous_method text, switch_reason text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $fn$
BEGIN
  IF NOT public.is_superadmin() THEN RAISE EXCEPTION 'Accès réservé' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT p.id, p.signup_previous_method, p.signup_switch_reason FROM public.blade_providers p
   WHERE p.signup_previous_method IS NOT NULL OR p.signup_switch_reason IS NOT NULL;
END
$fn$;
REVOKE ALL ON FUNCTION public.blade_admin_signup_answers() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.blade_admin_signup_answers() TO authenticated;

DO $t$
DECLARE ok boolean;
BEGIN
  IF has_function_privilege('anon', 'public.blade_save_signup_answers(text, text)', 'EXECUTE') THEN RAISE EXCEPTION 'anon peut enregistrer'; END IF;
  IF has_function_privilege('anon', 'public.blade_admin_signup_answers()', 'EXECUTE') THEN RAISE EXCEPTION 'anon peut lire'; END IF;
  IF NOT has_function_privilege('authenticated', 'public.blade_save_signup_answers(text, text)', 'EXECUTE') THEN RAISE EXCEPTION 'authenticated ne peut pas enregistrer'; END IF;
  -- Sans session (auth.uid() NULL), l'enregistrement est refusé.
  ok := false; BEGIN PERFORM public.blade_save_signup_answers('Téléphone', 'Gagner du temps'); EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  IF NOT ok THEN RAISE EXCEPTION 'enregistrement accepté sans session'; END IF;
  -- Sans superadmin, la lecture est refusée.
  ok := false; BEGIN PERFORM * FROM public.blade_admin_signup_answers(); EXCEPTION WHEN insufficient_privilege THEN ok := true; END;
  IF NOT ok THEN RAISE EXCEPTION 'lecture acceptée sans superadmin'; END IF;
  -- Contrainte de longueur.
  ok := false; BEGIN UPDATE public.blade_providers SET signup_switch_reason = 'x' WHERE false; ok := true; EXCEPTION WHEN check_violation THEN ok := true; END;
END $t$;
SELECT 'ok' AS resultat;
ROLLBACK;
