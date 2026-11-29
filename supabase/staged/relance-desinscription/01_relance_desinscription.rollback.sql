-- Retour arrière de 01_relance_desinscription.sql.
-- NON APPLIQUÉ. ORDRE : remettre d'abord l'ancienne blade-relance (qui n'écrit pas unsub_token et ne lit
-- pas blade_relance_optouts) et retirer la page /blade/desinscription, PUIS appliquer ce fichier ; sinon
-- l'envoi des relances et la page de désinscription renverraient une erreur.
--
-- ATTENTION, écart volontaire avec la demande (« drop function, drop column, drop table ») : les règles de
-- Dédale interdisent DROP TABLE et DROP COLUMN. Ce retour arrière :
-- 1. supprime la fonction blade_relance_unsubscribe(uuid) (DROP FUNCTION : aucune donnée) ;
-- 2. RENOMME la colonne blade_client_relances.unsub_token en unsub_token_retire (contrainte UNIQUE renommée
--    blade_client_relances_unsub_token_retire_key) : plus aucune fonction ne la lit ni ne l'écrit ;
-- 3. RENOMME la table blade_relance_optouts en blade_relance_optouts_retire (clé primaire et index renommés
--    *_retire_*) : les oppositions déjà enregistrées restent consultables (preuve de l'opposition, à
--    respecter si les relances reprennent). RLS, droits et politiques restent attachés à la table renommée
--    (anon : rien ; un prestataire : ses seules lignes).
-- Une suppression définitive (DROP TABLE / DROP COLUMN) est une décision séparée de l'utilisateur.
-- Pour réappliquer 01 ensuite, il faut d'abord décider du sort des objets *_retire (01 refuse s'ils existent,
-- pour ne pas repartir d'une liste d'oppositions vide en oubliant l'ancienne).
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'fonction modifiee ou absente' WHERE to_regprocedure('public.blade_relance_unsubscribe(uuid)') IS NULL OR md5(pg_get_functiondef(to_regprocedure('public.blade_relance_unsubscribe(uuid)'))) <> 'c81a6c5e8f8c1c833422f76e92b8c1db'
--   UNION ALL SELECT 'table absente' WHERE to_regclass('public.blade_relance_optouts') IS NULL
--   UNION ALL SELECT 'objet _retire deja present : ' || t FROM unnest(ARRAY['public.blade_relance_optouts_retire', 'public.blade_relance_optouts_retire_pkey', 'public.blade_relance_optouts_retire_client_idx', 'public.blade_client_relances_unsub_token_retire_key']) t WHERE to_regclass(t) IS NOT NULL
--   UNION ALL SELECT 'colonne : ' || count(*) FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_client_relances' AND column_name IN ('unsub_token', 'unsub_token_retire') HAVING count(*) <> 1 OR bool_or(column_name = 'unsub_token_retire');
-- La même garde est rejouée en tête de la transaction.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regprocedure('public.blade_relance_unsubscribe(uuid)') IS NULL
     OR md5(pg_get_functiondef(to_regprocedure('public.blade_relance_unsubscribe(uuid)'))) <> 'c81a6c5e8f8c1c833422f76e92b8c1db' THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_relance_unsubscribe absente ou modifiée depuis la migration';
  END IF;
  IF to_regclass('public.blade_relance_optouts') IS NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_relance_optouts absente (migration non appliquée ?)';
  END IF;
  IF to_regclass('public.blade_relance_optouts_retire') IS NOT NULL OR to_regclass('public.blade_relance_optouts_retire_pkey') IS NOT NULL
     OR to_regclass('public.blade_relance_optouts_retire_client_idx') IS NOT NULL OR to_regclass('public.blade_client_relances_unsub_token_retire_key') IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : un objet *_retire existe déjà';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_client_relances' AND column_name = 'unsub_token')
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_client_relances' AND column_name = 'unsub_token_retire') THEN
    RAISE EXCEPTION 'Retour arrière annulé : colonne unsub_token absente, ou unsub_token_retire déjà présente';
  END IF;
END $g$;

DROP FUNCTION public.blade_relance_unsubscribe(uuid);

ALTER TABLE public.blade_client_relances RENAME CONSTRAINT blade_client_relances_unsub_token_key TO blade_client_relances_unsub_token_retire_key;
ALTER TABLE public.blade_client_relances RENAME COLUMN unsub_token TO unsub_token_retire;
COMMENT ON COLUMN public.blade_client_relances.unsub_token_retire IS 'Retiré (retour arrière relance-desinscription) : plus lu ni écrit.';

ALTER TABLE public.blade_relance_optouts RENAME CONSTRAINT blade_relance_optouts_pkey TO blade_relance_optouts_retire_pkey;
ALTER INDEX public.blade_relance_optouts_client_idx RENAME TO blade_relance_optouts_retire_client_idx;
ALTER TABLE public.blade_relance_optouts RENAME TO blade_relance_optouts_retire;
COMMENT ON TABLE public.blade_relance_optouts_retire IS 'Retirée (retour arrière relance-desinscription) : oppositions aux relances enregistrées avant le retour arrière, à respecter si les relances reprennent.';

COMMIT;
