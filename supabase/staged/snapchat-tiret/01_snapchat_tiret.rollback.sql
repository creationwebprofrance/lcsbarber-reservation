-- Retour arrière de 01_snapchat_tiret.sql.
-- NON APPLIQUÉ. Le front qui accepte le tiret (s'il a été élargi) doit être remis à l'ancien motif AVANT,
-- sinon l'inscription avec un pseudo à tiret renverrait l'erreur « Pseudo Snapchat invalide ».
--
-- 1. REFUSÉ s'il existe une ligne de blade_providers dont le pseudo Snapchat contient un tiret : l'ancienne
--    contrainte ne pourrait pas être posée. Dans ce cas, décider avec l'utilisateur (corriger le pseudo du
--    prestataire avec son accord) avant de relancer ; ce fichier ne modifie aucune donnée.
-- 2. blade_providers_snapchat_check revient à CHECK (snapchat IS NULL OR snapchat ~ '^[A-Za-z0-9._]{1,30}$').
-- 3. blade_register_provider(text,text,text,text,text,text,text) revient exactement à sa définition
--    d'origine (md5 669229fc66d01ff19744ba0d6f39ed52, vérifié dans le test annulé) ; CREATE OR REPLACE
--    garde propriétaire et droits.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'fonction modifiee ou absente' WHERE to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)') IS NULL OR md5(pg_get_functiondef(to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)'))) <> 'a19cf4493b49fd8286ed0ea87287e0cc'
--   UNION ALL SELECT 'contrainte differente ou absente' WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.blade_providers'::regclass AND conname = 'blade_providers_snapchat_check' AND pg_get_constraintdef(oid) = 'CHECK (((snapchat IS NULL) OR (snapchat ~ ''^[A-Za-z0-9._-]{1,30}$''::text)))')
--   UNION ALL SELECT 'pseudos snapchat avec tiret : ' || count(*) FROM public.blade_providers WHERE snapchat LIKE '%-%' HAVING count(*) > 0;
-- La même garde est rejouée en tête de la transaction.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
DECLARE n int;
BEGIN
  IF to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)') IS NULL
     OR md5(pg_get_functiondef(to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)'))) <> 'a19cf4493b49fd8286ed0ea87287e0cc' THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_register_provider (7 arguments) absente ou modifiée depuis la migration';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.blade_providers'::regclass AND conname = 'blade_providers_snapchat_check'
      AND pg_get_constraintdef(oid) = 'CHECK (((snapchat IS NULL) OR (snapchat ~ ''^[A-Za-z0-9._-]{1,30}$''::text)))') THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_providers_snapchat_check absente ou différente du nouveau motif (migration non appliquée ?)';
  END IF;
  SELECT count(*) INTO n FROM public.blade_providers WHERE snapchat LIKE '%-%';
  IF n > 0 THEN
    RAISE EXCEPTION 'Retour arrière annulé : % pseudo(s) Snapchat contiennent un tiret ; l''ancien motif les refuserait', n;
  END IF;
END $g$;

ALTER TABLE public.blade_providers DROP CONSTRAINT blade_providers_snapchat_check;
ALTER TABLE public.blade_providers ADD CONSTRAINT blade_providers_snapchat_check CHECK (snapchat IS NULL OR snapchat ~ '^[A-Za-z0-9._]{1,30}$');

CREATE OR REPLACE FUNCTION public.blade_register_provider(p_display_name text, p_first_name text, p_last_name text, p_phone text, p_instagram text DEFAULT NULL::text, p_snapchat text DEFAULT NULL::text, p_tiktok text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_email text;
  -- Espaces de début et de fin retirés, espaces multiples réduits à un seul.
  v_first text := NULLIF(regexp_replace(btrim(coalesce(p_first_name, '')), '\s+', ' ', 'g'), '');
  v_last text := NULLIF(regexp_replace(btrim(coalesce(p_last_name, '')), '\s+', ' ', 'g'), '');
  v_phone text := NULLIF(regexp_replace(btrim(coalesce(p_phone, '')), '\s+', ' ', 'g'), '');
  -- Pseudos : tous les espaces et le ou les « @ » initiaux retirés.
  v_insta text := NULLIF(regexp_replace(regexp_replace(coalesce(p_instagram, ''), '\s', '', 'g'), '^@+', ''), '');
  v_snap text := NULLIF(regexp_replace(regexp_replace(coalesce(p_snapchat, ''), '\s', '', 'g'), '^@+', ''), '');
  v_tiktok text := NULLIF(regexp_replace(regexp_replace(coalesce(p_tiktok, ''), '\s', '', 'g'), '^@+', ''), '');
BEGIN
  -- Contrôles repris tels quels de blade_register_provider(text) : compte connecté, pas de doublon.
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Connexion requise'; END IF;
  IF EXISTS(SELECT 1 FROM public.blade_providers WHERE user_id=auth.uid()) THEN RETURN public.blade_my_provider(); END IF;
  IF v_first IS NULL THEN RAISE EXCEPTION 'Prénom requis'; END IF;
  IF length(v_first) > 60 OR v_first ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Prénom invalide (60 caractères au plus)'; END IF;
  IF v_last IS NULL THEN RAISE EXCEPTION 'Nom requis'; END IF;
  IF length(v_last) > 60 OR v_last ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'Nom invalide (60 caractères au plus)'; END IF;
  IF v_phone IS NULL THEN RAISE EXCEPTION 'Téléphone requis'; END IF;
  IF length(v_phone) NOT BETWEEN 8 AND 20 OR v_phone !~ '^\+?[0-9][0-9 .-]*[0-9]$'
     OR length(regexp_replace(v_phone, '[^0-9]', '', 'g')) NOT BETWEEN 8 AND 15 THEN
    RAISE EXCEPTION 'Téléphone invalide (chiffres, espaces, +, points ou tirets ; 8 à 20 caractères)';
  END IF;
  IF v_insta IS NOT NULL AND v_insta !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'Pseudo Instagram invalide (lettres, chiffres, point ou tiret bas ; 30 caractères au plus)'; END IF;
  IF v_snap IS NOT NULL AND v_snap !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'Pseudo Snapchat invalide (lettres, chiffres, point ou tiret bas ; 30 caractères au plus)'; END IF;
  IF v_tiktok IS NOT NULL AND v_tiktok !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'Pseudo TikTok invalide (lettres, chiffres, point ou tiret bas ; 30 caractères au plus)'; END IF;
  SELECT email INTO v_email FROM auth.users WHERE id=auth.uid();
  INSERT INTO public.blade_providers(id,user_id,status,display_name,email,first_name,last_name,phone,instagram,snapchat,tiktok)
  VALUES (gen_random_uuid(), auth.uid(), 'pending', trim(p_display_name), lower(v_email), v_first, v_last, v_phone, v_insta, v_snap, v_tiktok);
  RETURN public.blade_my_provider();
END $function$;

COMMIT;
