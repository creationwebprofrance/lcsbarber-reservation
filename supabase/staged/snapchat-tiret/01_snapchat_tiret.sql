-- Pseudos Snapchat : accepter le tiret « - ».
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur. Indépendant du front :
-- l'ancien front envoie déjà le pseudo tel quel (le serveur le refusait seulement s'il contenait « - »).
--
-- Pourquoi : un pseudo Snapchat peut contenir un tiret ; l'inscription (/blade/devenir-pro) le refusait
-- (remarque de Cerbère du 2026-11-26, canal). Instagram et TikTok n'acceptent pas le tiret : inchangés.
--
-- Ce que fait la migration :
-- 1. La contrainte blade_providers_snapchat_check est remplacée (même nom) par
--      CHECK (snapchat IS NULL OR snapchat ~ '^[A-Za-z0-9._-]{1,30}$')
--    L'ancien motif est strictement inclus dans le nouveau : toutes les lignes existantes restent valides.
-- 2. blade_register_provider(text,text,text,text,text,text,text) : reprise intégralement de
--    pg_get_functiondef (2026-11-29, md5 669229fc66d01ff19744ba0d6f39ed52) ; seule la ligne du contrôle
--    Snapchat change (motif '^[A-Za-z0-9._-]{1,30}$' et message « … point, tiret ou tiret bas … »).
--    CREATE OR REPLACE garde propriétaire, SECURITY DEFINER, search_path et droits
--    (proacl {postgres=X, authenticated=X, service_role=X} : ni anon ni PUBLIC).
--
-- Risques :
--   - Le remplacement de la contrainte prend un verrou ACCESS EXCLUSIVE bref sur blade_providers (table lue
--     par presque toutes les RPC) et relit la table pour valider : lock_timeout 5 s, la migration échoue
--     proprement plutôt que d'attendre.
--   - Un pseudo avec tiret devient un lien vers snapchat.com/add/<pseudo> dans le superadmin : le tiret ne
--     permet ni de changer d'hôte ni d'ajouter un chemin. Le front (ProviderContact) reteste le motif :
--     à élargir de la même façon côté front (hors de cette migration), sinon le pseudo s'affiche sans lien.
--
-- Contrôle préalable : doit renvoyer 0 ligne (sinon, ne pas appliquer et faire reprendre par Dédale).
--   SELECT 'fonction modifiee ou absente' WHERE to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)') IS NULL OR md5(pg_get_functiondef(to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)'))) <> '669229fc66d01ff19744ba0d6f39ed52'
--   UNION ALL SELECT 'contrainte differente ou absente' WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.blade_providers'::regclass AND conname = 'blade_providers_snapchat_check' AND pg_get_constraintdef(oid) = 'CHECK (((snapchat IS NULL) OR (snapchat ~ ''^[A-Za-z0-9._]{1,30}$''::text)))');
-- La même garde est rejouée en tête de la transaction.
--
-- Retour arrière : 01_snapchat_tiret.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)') IS NULL
     OR md5(pg_get_functiondef(to_regprocedure('public.blade_register_provider(text,text,text,text,text,text,text)'))) <> '669229fc66d01ff19744ba0d6f39ed52' THEN
    RAISE EXCEPTION 'Migration annulée : blade_register_provider (7 arguments) absente ou modifiée depuis la préparation (migration déjà appliquée ?)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.blade_providers'::regclass AND conname = 'blade_providers_snapchat_check'
      AND pg_get_constraintdef(oid) = 'CHECK (((snapchat IS NULL) OR (snapchat ~ ''^[A-Za-z0-9._]{1,30}$''::text)))') THEN
    RAISE EXCEPTION 'Migration annulée : blade_providers_snapchat_check absente ou différente de l''ancien motif';
  END IF;
END $g$;

ALTER TABLE public.blade_providers DROP CONSTRAINT blade_providers_snapchat_check;
ALTER TABLE public.blade_providers ADD CONSTRAINT blade_providers_snapchat_check CHECK (snapchat IS NULL OR snapchat ~ '^[A-Za-z0-9._-]{1,30}$');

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
  IF v_snap IS NOT NULL AND v_snap !~ '^[A-Za-z0-9._-]{1,30}$' THEN RAISE EXCEPTION 'Pseudo Snapchat invalide (lettres, chiffres, point, tiret ou tiret bas ; 30 caractères au plus)'; END IF;
  IF v_tiktok IS NOT NULL AND v_tiktok !~ '^[A-Za-z0-9._]{1,30}$' THEN RAISE EXCEPTION 'Pseudo TikTok invalide (lettres, chiffres, point ou tiret bas ; 30 caractères au plus)'; END IF;
  SELECT email INTO v_email FROM auth.users WHERE id=auth.uid();
  INSERT INTO public.blade_providers(id,user_id,status,display_name,email,first_name,last_name,phone,instagram,snapchat,tiktok)
  VALUES (gen_random_uuid(), auth.uid(), 'pending', trim(p_display_name), lower(v_email), v_first, v_last, v_phone, v_insta, v_snap, v_tiktok);
  RETURN public.blade_my_provider();
END $function$;

COMMIT;
