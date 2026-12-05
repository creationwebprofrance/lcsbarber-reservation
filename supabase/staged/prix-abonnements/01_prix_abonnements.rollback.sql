-- Retour arrière de 01_prix_abonnements.sql.
-- NON APPLIQUÉ. À lancer seulement avec l'accord de l'utilisateur, APRÈS avoir retiré du site l'onglet
-- « Abonnements » (appels à blade_admin_set_plan_prices et blade_admin_subscriptions) et toute lecture de
-- blade_plan_prices par le navigateur (sinon ces appels échouent).
--
-- Ce que fait le fichier :
--   1. Supprime les 3 fonctions (aucune donnée) : blade_plan_prices, blade_admin_set_plan_prices,
--      blade_admin_subscriptions. La fonction edge blade-subscription, qui appelle blade_plan_prices,
--      retombe alors sur sa grille PLANS du code : SI LE SUPERADMIN A CHANGÉ LES PRIX, les nouveaux
--      Checkout reviennent aux montants du code (nouveau prix Stripe créé au besoin ; les abonnements
--      en cours ne changent pas). Recopier d'abord les prix voulus dans PLANS si on veut les garder.
--   2. NE SUPPRIME PAS la table : public.blade_plan_prices est RENOMMÉE blade_plan_prices_rollback_AAAAMMJJ
--      (date du jour à Paris) et sa clé primaire reçoit le suffixe _rb_AAAAMMJJ ; les prix restent
--      lisibles par service_role seulement (RLS activée, aucun droit pour anon ni authenticated).
--      La migration refuse de repartir tant qu'une table blade_plan_prices_rollback_* existe.
--      Une suppression définitive (DROP TABLE) reste une décision séparée de l'utilisateur.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'table absente : public.blade_plan_prices' WHERE to_regclass('public.blade_plan_prices') IS NULL
--   UNION ALL SELECT 'table de retour arriere du jour existe deja'
--     WHERE to_regclass('public.blade_plan_prices_rollback_' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD')) IS NOT NULL
--   UNION ALL SELECT 'fonction absente : ' || f FROM unnest(ARRAY['public.blade_plan_prices()',
--     'public.blade_admin_set_plan_prices(integer,integer,integer,integer)', 'public.blade_admin_subscriptions()']) f
--     WHERE to_regprocedure(f) IS NULL;
-- La même garde est rejouée en tête de la transaction.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regclass('public.blade_plan_prices') IS NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : public.blade_plan_prices absente (migration non appliquée ou déjà annulée)';
  END IF;
  IF to_regclass('public.blade_plan_prices_rollback_' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD')) IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : une table blade_plan_prices_rollback du jour existe déjà';
  END IF;
  IF to_regprocedure('public.blade_plan_prices()') IS NULL
     OR to_regprocedure('public.blade_admin_set_plan_prices(integer,integer,integer,integer)') IS NULL
     OR to_regprocedure('public.blade_admin_subscriptions()') IS NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : une des trois fonctions est absente';
  END IF;
END $g$;

-- 1. Fonctions (aucune donnée).
DROP FUNCTION public.blade_admin_subscriptions();
DROP FUNCTION public.blade_admin_set_plan_prices(integer, integer, integer, integer);
DROP FUNCTION public.blade_plan_prices();

-- 2. La table est renommée, jamais supprimée.
DO $r$
DECLARE d text := to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD'); t text;
BEGIN
  t := 'blade_plan_prices_rollback_' || d;
  EXECUTE format('ALTER TABLE public.blade_plan_prices RENAME TO %I', t);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_plan_prices_pkey TO %I', t, 'blade_plan_prices_pkey_rb_' || d);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  EXECUTE format('COMMENT ON TABLE public.%I IS %L', t,
    'Prix des abonnements BLADE mis hors service par 01_prix_abonnements.rollback.sql (' || d || ') ; conservés, service_role seulement.');
END $r$;

COMMIT;
