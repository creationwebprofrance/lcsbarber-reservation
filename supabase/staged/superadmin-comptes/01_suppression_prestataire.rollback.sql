-- Retirer d'abord le front de suppression et blade-admin après reprise des purges.
-- Les comptes et fichiers déjà effacés ne sont pas restaurés. Le journal reste privé.
-- Contrôle préalable en lecture seule entre les repères, zéro ligne attendue.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public, pg_temp;

DO $garde$
DECLARE anomalie text;
BEGIN
  FOR anomalie IN
    -- Début du contrôle préalable
    SELECT 'journal absent ou RLS désactivée' WHERE NOT EXISTS (
      SELECT FROM pg_class WHERE oid = to_regclass('public.blade_provider_deletions') AND relrowsecurity)
    UNION ALL SELECT 'journal déjà archivé' WHERE EXISTS (
      SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace
      AND starts_with(relname, 'blade_provider_deletions_rollback_'))
    UNION ALL SELECT signature FROM (VALUES
      ('public.blade_admin_delete_preview(uuid)', '09bcca3bc56ebcec97c2e11f29a2f1c9'),
      ('public.blade_admin_delete_provider(uuid,text)', 'd07a60e22b8efa70def78fc9a26fd9fe')
    ) AS attendu(signature, empreinte)
    WHERE NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(signature) AND prosecdef
      AND md5(replace(prosrc, chr(13), '')) = empreinte)
    -- Fin du contrôle préalable
  LOOP
    RAISE EXCEPTION 'Retour arrière annulé, vérifier le schéma (%).', anomalie;
  END LOOP;
END
$garde$;

DROP FUNCTION public.blade_admin_delete_provider(uuid,text);
DROP FUNCTION public.blade_admin_delete_preview(uuid);

DO $archive$
DECLARE jour text := to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD');
BEGIN
  REVOKE ALL ON public.blade_provider_deletions FROM PUBLIC, anon, authenticated;
  REVOKE UPDATE (files_purged_at) ON public.blade_provider_deletions FROM service_role;
  EXECUTE format('ALTER TABLE public.blade_provider_deletions RENAME CONSTRAINT blade_provider_deletions_pkey TO %I',
                 'blade_provider_deletions_pkey_rb_' || jour);
  EXECUTE format('ALTER TABLE public.blade_provider_deletions RENAME TO %I',
                 'blade_provider_deletions_rollback_' || jour);
END
$archive$;
COMMIT;
