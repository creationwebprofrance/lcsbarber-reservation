-- Prix des abonnements prestataires réglables par le superadmin + vue « qui est abonné à quoi ».
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur.
--
-- Pourquoi :
--   Le propriétaire veut un onglet « Abonnements » dans l'espace superadmin BLADE pour modifier lui-même
--   les prix des plans Pro et Premium (mensuel et annuel) et voir l'abonnement de chaque prestataire.
--   La fonction edge blade-subscription lit déjà la RPC blade_plan_prices (service_role) et retombe sur
--   sa grille PLANS si la RPC est absente ou renvoie une valeur hors 100..100000 : appliquer cette
--   migration ne change donc aucun prix (valeurs initiales = grille PLANS actuelle).
--
-- Ce que fait la migration :
--   1. Table public.blade_plan_prices (plan 'pro'|'premium', billing 'month'|'year', amount_cents
--      100..100000, updated_at, updated_by uuid NULL), clé primaire (plan, billing), 4 lignes initiales
--      lues dans supabase/functions/blade-subscription/index.ts (const PLANS) le 2026-12-05 :
--      pro 1990 / 21490, premium 3990 / 43090 (centimes).
--      RLS activée, AUCUNE politique, aucun droit pour anon ni authenticated (comme blade_reviews, à la
--      demande du propriétaire) ; service_role seul y accède directement. ÉCART VOULU à la règle
--      « politique RESTRICTIVE Blade scoped » : la table n'a pas de provider_id (prix communs à tous).
--   2. public.blade_plan_prices() -> jsonb, SECURITY DEFINER, STABLE, EXECUTE anon, authenticated,
--      service_role (la fonction edge l'appelle en service_role) :
--      {"pro":{"month":1990,"year":21490},"premium":{"month":3990,"year":43090}}.
--   3. public.blade_admin_set_plan_prices(p_pro_month int, p_pro_year int, p_premium_month int,
--      p_premium_year int) -> jsonb (même forme que blade_plan_prices), EXECUTE authenticated seul :
--      superadmin seulement (public.is_superadmin(), comme blade_admin_set_comp_plan, ERRCODE 42501) ;
--      refuse (ERRCODE 22023) une valeur NULL ou hors 100..100000, un annuel >= 12 × mensuel du même
--      plan, un premium <= pro pour la même périodicité ; met à jour les 4 lignes (updated_at = now(),
--      updated_by = auth.uid()).
--   4. public.blade_admin_subscriptions() -> jsonb (tableau), EXECUTE authenticated seul, superadmin
--      seulement (ERRCODE 42501) : un élément par ligne de blade_providers (tous statuts), sans
--      identifiant Stripe, e-mail ni téléphone.
--   Aucune donnée existante n'est modifiée ; aucune fonction existante n'est remplacée.
--
-- Effets :
--   - Aucun changement visible tant que le superadmin ne modifie pas les prix. Après une modification,
--     le prochain Checkout crée un nouveau prix Stripe (lookup_key transférée) ; les abonnements en cours
--     gardent leur ancien prix (logique existante de ensurePrice).
--   - blade_plan_prices est publique (anon) : les prix sont publics par nature (page /blade/tarifs).
--
-- Risques :
--   - planFromSubscription (blade-subscription) reconnaît le plan d'abonnement d'abord par la métadonnée
--     puis par le produit blade_<plan>_<billing> ; le repli par montant ne connaît que la grille PLANS
--     (sans conséquence pour les abonnements créés par Checkout BLADE, qui ont la métadonnée).
--   - Les montants affichés côté navigateur (/blade/tarifs) restent ceux du code tant que le front ne lit
--     pas blade_plan_prices : à brancher en même temps que l'onglet.
--   - Verrou bref : CREATE TABLE sans FK ; lock_timeout 5 s.
--
-- Contrôle préalable : doit renvoyer 0 ligne (sinon, ne pas appliquer et faire reprendre par Dédale).
--   SELECT 'table existe deja : ' || t FROM unnest(ARRAY['public.blade_plan_prices']) t WHERE to_regclass(t) IS NOT NULL
--   UNION ALL SELECT 'table de retour arriere presente : ' || c.relname FROM pg_class c
--     WHERE c.relnamespace = 'public'::regnamespace AND c.relname LIKE 'blade\_plan\_prices\_rollback\_%'
--   UNION ALL SELECT 'fonction existe deja : ' || proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--     AND proname IN ('blade_plan_prices', 'blade_admin_set_plan_prices', 'blade_admin_subscriptions')
--   UNION ALL SELECT 'objet attendu absent : ' || t FROM unnest(ARRAY['public.blade_providers', 'public.blade_subscriptions']) t
--     WHERE to_regclass(t) IS NULL
--   UNION ALL SELECT 'fonction attendue absente : ' || f FROM unnest(ARRAY['public.is_superadmin()', 'public.blade_effective_plan(uuid)']) f
--     WHERE to_regprocedure(f) IS NULL
--   UNION ALL SELECT 'colonne attendue absente : ' || c FROM unnest(ARRAY['blade_subscriptions.plan', 'blade_subscriptions.status',
--     'blade_subscriptions.current_period_end', 'blade_subscriptions.cancel_at_period_end', 'blade_subscriptions.comp_plan',
--     'blade_subscriptions.comp_until', 'blade_subscriptions.stripe_subscription_id', 'blade_providers.display_name',
--     'blade_providers.status', 'blade_providers.created_at']) c
--     WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns ic WHERE ic.table_schema = 'public'
--       AND ic.table_name = split_part(c, '.', 1) AND ic.column_name = split_part(c, '.', 2));
-- La même garde est rejouée en tête de la transaction.
--
-- Retour arrière : 01_prix_abonnements.rollback.sql (supprime les 3 fonctions, RENOMME la table sans
-- supprimer ses lignes ; la fonction edge retombe alors sur sa grille PLANS).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
DECLARE missing text;
BEGIN
  IF to_regclass('public.blade_plan_prices') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration annulée : public.blade_plan_prices existe déjà';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'blade\_plan\_prices\_rollback\_%') THEN
    RAISE EXCEPTION 'Migration annulée : une table blade_plan_prices_rollback_* existe (retour arrière précédent à examiner)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('blade_plan_prices', 'blade_admin_set_plan_prices', 'blade_admin_subscriptions')) THEN
    RAISE EXCEPTION 'Migration annulée : une des nouvelles fonctions existe déjà';
  END IF;
  IF to_regclass('public.blade_providers') IS NULL OR to_regclass('public.blade_subscriptions') IS NULL
     OR to_regprocedure('public.is_superadmin()') IS NULL OR to_regprocedure('public.blade_effective_plan(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Migration annulée : table ou fonction attendue absente';
  END IF;
  SELECT string_agg(c, ', ') INTO missing FROM unnest(ARRAY['blade_subscriptions.plan', 'blade_subscriptions.status',
    'blade_subscriptions.current_period_end', 'blade_subscriptions.cancel_at_period_end', 'blade_subscriptions.comp_plan',
    'blade_subscriptions.comp_until', 'blade_subscriptions.stripe_subscription_id', 'blade_providers.display_name',
    'blade_providers.status', 'blade_providers.created_at']) c
    WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns ic WHERE ic.table_schema = 'public'
      AND ic.table_name = split_part(c, '.', 1) AND ic.column_name = split_part(c, '.', 2));
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration annulée : colonne(s) attendue(s) absente(s) : %', missing;
  END IF;
END $g$;

-- 1. Grille de prix (centimes d'euro).
CREATE TABLE public.blade_plan_prices (
  plan text NOT NULL CONSTRAINT blade_plan_prices_plan_check CHECK (plan IN ('pro', 'premium')),
  billing text NOT NULL CONSTRAINT blade_plan_prices_billing_check CHECK (billing IN ('month', 'year')),
  amount_cents integer NOT NULL CONSTRAINT blade_plan_prices_amount_check CHECK (amount_cents BETWEEN 100 AND 100000),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NULL,
  CONSTRAINT blade_plan_prices_pkey PRIMARY KEY (plan, billing)
);
COMMENT ON TABLE public.blade_plan_prices IS 'Prix des abonnements prestataires BLADE (centimes). Lu par blade_plan_prices (public) et la fonction edge blade-subscription ; écrit seulement par blade_admin_set_plan_prices (superadmin) et service_role.';
COMMENT ON COLUMN public.blade_plan_prices.updated_by IS 'auth.uid() du superadmin qui a fait la dernière modification (NULL pour la grille initiale).';

ALTER TABLE public.blade_plan_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_plan_prices FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blade_plan_prices TO service_role;

-- Grille actuelle de supabase/functions/blade-subscription/index.ts (const PLANS, lue le 2026-12-05).
INSERT INTO public.blade_plan_prices (plan, billing, amount_cents) VALUES
  ('pro', 'month', 1990),
  ('pro', 'year', 21490),
  ('premium', 'month', 3990),
  ('premium', 'year', 43090);

-- 2. Lecture publique de la grille.
CREATE FUNCTION public.blade_plan_prices()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
  SELECT jsonb_build_object(
    'pro', jsonb_build_object(
      'month', (SELECT amount_cents FROM public.blade_plan_prices WHERE plan = 'pro' AND billing = 'month'),
      'year', (SELECT amount_cents FROM public.blade_plan_prices WHERE plan = 'pro' AND billing = 'year')),
    'premium', jsonb_build_object(
      'month', (SELECT amount_cents FROM public.blade_plan_prices WHERE plan = 'premium' AND billing = 'month'),
      'year', (SELECT amount_cents FROM public.blade_plan_prices WHERE plan = 'premium' AND billing = 'year')))
$function$;
REVOKE ALL ON FUNCTION public.blade_plan_prices() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blade_plan_prices() TO anon, authenticated, service_role;

-- 3. Modification par le superadmin.
CREATE FUNCTION public.blade_admin_set_plan_prices(p_pro_month integer, p_pro_year integer, p_premium_month integer, p_premium_year integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE n integer;
BEGIN
  IF NOT public.is_superadmin() THEN RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501'; END IF;
  IF p_pro_month IS NULL OR p_pro_year IS NULL OR p_premium_month IS NULL OR p_premium_year IS NULL THEN
    RAISE EXCEPTION 'Les quatre prix sont obligatoires' USING ERRCODE = '22023';
  END IF;
  IF p_pro_month NOT BETWEEN 100 AND 100000 OR p_pro_year NOT BETWEEN 100 AND 100000
     OR p_premium_month NOT BETWEEN 100 AND 100000 OR p_premium_year NOT BETWEEN 100 AND 100000 THEN
    RAISE EXCEPTION 'Prix invalide : chaque montant doit être compris entre 1,00 € et 1 000,00 €' USING ERRCODE = '22023';
  END IF;
  IF p_pro_year >= 12 * p_pro_month THEN
    RAISE EXCEPTION 'Le prix annuel Pro doit être inférieur à 12 fois le prix mensuel Pro' USING ERRCODE = '22023';
  END IF;
  IF p_premium_year >= 12 * p_premium_month THEN
    RAISE EXCEPTION 'Le prix annuel Premium doit être inférieur à 12 fois le prix mensuel Premium' USING ERRCODE = '22023';
  END IF;
  IF p_premium_month <= p_pro_month THEN
    RAISE EXCEPTION 'Le prix mensuel Premium doit être supérieur au prix mensuel Pro' USING ERRCODE = '22023';
  END IF;
  IF p_premium_year <= p_pro_year THEN
    RAISE EXCEPTION 'Le prix annuel Premium doit être supérieur au prix annuel Pro' USING ERRCODE = '22023';
  END IF;
  UPDATE public.blade_plan_prices AS t
     SET amount_cents = v.amount, updated_at = now(), updated_by = auth.uid()
    FROM (VALUES ('pro', 'month', p_pro_month), ('pro', 'year', p_pro_year),
                 ('premium', 'month', p_premium_month), ('premium', 'year', p_premium_year)) AS v(plan, billing, amount)
   WHERE t.plan = v.plan AND t.billing = v.billing;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n <> 4 THEN
    RAISE EXCEPTION 'Grille de prix incomplète (% ligne(s) sur 4)', n USING ERRCODE = 'P0002';
  END IF;
  RETURN public.blade_plan_prices();
END $function$;
REVOKE ALL ON FUNCTION public.blade_admin_set_plan_prices(integer, integer, integer, integer) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_set_plan_prices(integer, integer, integer, integer) TO authenticated;

-- 4. Qui est abonné à quoi (superadmin). Ni identifiant Stripe, ni e-mail, ni téléphone.
CREATE FUNCTION public.blade_admin_subscriptions()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public
AS $function$
BEGIN
  IF NOT public.is_superadmin() THEN RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501'; END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
        'provider_id', p.id,
        'display_name', p.display_name,
        'provider_status', p.status,
        'stored_plan', COALESCE(s.plan, 'free'),
        'effective_plan', public.blade_effective_plan(p.id),
        'status', COALESCE(s.status, 'none'),
        'current_period_end', s.current_period_end,
        'cancel_at_period_end', COALESCE(s.cancel_at_period_end, false),
        'comp_plan', s.comp_plan,
        'comp_until', s.comp_until,
        'has_stripe', s.stripe_subscription_id IS NOT NULL)
      ORDER BY p.created_at, p.id)
    FROM public.blade_providers p
    LEFT JOIN public.blade_subscriptions s ON s.provider_id = p.id), '[]'::jsonb);
END $function$;
REVOKE ALL ON FUNCTION public.blade_admin_subscriptions() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_subscriptions() TO authenticated;

COMMIT;
