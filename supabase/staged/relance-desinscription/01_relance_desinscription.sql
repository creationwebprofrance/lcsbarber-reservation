-- Lien de désinscription des e-mails de relance (blade-relance).
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur, AVANT le déploiement de
-- la fonction edge blade-relance qui écrit unsub_token et lit blade_relance_optouts, et AVANT la mise en ligne
-- de la page /blade/desinscription qui appelle la RPC. La migration est additive : l'actuelle blade-relance
-- continue de marcher pendant l'intervalle (elle n'écrit pas unsub_token, qui reste NULL).
--
-- Pourquoi : aucune relance ne doit partir sans moyen simple de s'y opposer (RGPD, prospection par e-mail ;
-- demande de Cerbère du 2026-11-26 avant toute relance des anciens clients LCS importés).
--
-- Ce que fait la migration :
-- 1. Table public.blade_relance_optouts (provider_id, client_id, created_at), clé primaire (provider_id,
--    client_id) : un client désinscrit ne reçoit plus de relance DE CE prestataire (les autres prestataires
--    ne sont pas concernés). Clés étrangères ON DELETE CASCADE vers blade_providers et clients, index sur
--    client_id (suppressions en cascade depuis clients).
--    RLS activée. Droits : rien pour PUBLIC ni anon ; authenticated : SELECT seulement ; service_role : tout.
--    Politiques (modèle blade_legacy_client_import et blade_subscriptions) :
--      « Blade scoped relance optouts » RESTRICTIVE, ALL, authenticated : blade_owns_provider(provider_id) ;
--      « Providers read their own relance optouts » PERMISSIVE, SELECT, authenticated :
--        EXISTS (blade_providers p WHERE p.id = provider_id AND p.user_id = auth.uid()).
--    Aucune politique d'écriture : seules service_role (blade-relance) et la RPC ci-dessous écrivent.
-- 2. Colonne blade_client_relances.unsub_token uuid NULLABLE, contrainte UNIQUE
--    blade_client_relances_unsub_token_key (plusieurs NULL autorisés). Sans valeur par défaut : blade-relance
--    doit la renseigner (crypto.randomUUID(), jeton aléatoire de 122 bits) à chaque envoi.
--    La table a 0 ligne au 2026-11-29.
-- 3. RPC public.blade_relance_unsubscribe(p_token uuid) -> jsonb, SECURITY DEFINER, search_path = public :
--    jeton null ou inconnu -> {"ok": false}, sans erreur ; sinon insère (provider_id, client_id) dans
--    blade_relance_optouts ON CONFLICT DO NOTHING (idempotent) et renvoie {"ok": true, "provider": <nom
--    public du prestataire>}. Ne renvoie jamais l'e-mail ni le nom du client.
--    EXECUTE : anon, authenticated, service_role ; révoqué de PUBLIC.
--
-- Confidentialité : le jeton est un lien porteur (comme blade_trip_public) : qui l'a peut désinscrire ce
-- client de ce prestataire, et apprend seulement le nom public du prestataire. blade_client_relances reste
-- lisible du seul prestataire propriétaire (politique existante « Owner reads own relances »), jetons compris.
--
-- Risques :
--   - CREATE TABLE avec clés étrangères et ALTER TABLE blade_client_relances prennent des verrous brefs
--     (blade_providers, clients, blade_client_relances) : lock_timeout 5 s.
--   - Tant que blade-relance n'est pas déployée, unsub_token reste NULL et les e-mails n'ont pas de lien :
--     ne relancer aucun ancien client LCS avant le déploiement.
--   - La désinscription vaut par prestataire (pas de liste d'opposition globale) : conforme à la demande.
--
-- Contrôle préalable : doit renvoyer 0 ligne (sinon, ne pas appliquer et faire reprendre par Dédale).
--   SELECT 'table existe deja : ' || t FROM unnest(ARRAY['public.blade_relance_optouts', 'public.blade_relance_optouts_retire']) t WHERE to_regclass(t) IS NOT NULL
--   UNION ALL SELECT 'colonne existe deja : ' || column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_client_relances' AND column_name IN ('unsub_token', 'unsub_token_retire')
--   UNION ALL SELECT 'fonction existe deja' FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'blade_relance_unsubscribe'
--   UNION ALL SELECT 'objet attendu absent : ' || t FROM unnest(ARRAY['public.blade_client_relances', 'public.blade_providers', 'public.clients']) t WHERE to_regclass(t) IS NULL
--   UNION ALL SELECT 'blade_owns_provider absente' WHERE to_regprocedure('public.blade_owns_provider(uuid)') IS NULL;
-- La même garde est rejouée en tête de la transaction.
--
-- Retour arrière : 01_relance_desinscription.rollback.sql (renomme au lieu de supprimer, voir son en-tête).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regclass('public.blade_relance_optouts') IS NOT NULL OR to_regclass('public.blade_relance_optouts_retire') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration annulée : blade_relance_optouts (ou _retire) existe déjà (migration déjà appliquée, ou retour arrière à traiter)';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'blade_client_relances'
      AND column_name IN ('unsub_token', 'unsub_token_retire')) THEN
    RAISE EXCEPTION 'Migration annulée : blade_client_relances.unsub_token (ou _retire) existe déjà';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'blade_relance_unsubscribe') THEN
    RAISE EXCEPTION 'Migration annulée : blade_relance_unsubscribe existe déjà';
  END IF;
  IF to_regclass('public.blade_client_relances') IS NULL OR to_regclass('public.blade_providers') IS NULL
     OR to_regclass('public.clients') IS NULL OR to_regprocedure('public.blade_owns_provider(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Migration annulée : table ou fonction attendue absente';
  END IF;
END $g$;

-- 1. Oppositions aux relances, par prestataire et par client.
CREATE TABLE public.blade_relance_optouts (
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider_id, client_id)
);
CREATE INDEX blade_relance_optouts_client_idx ON public.blade_relance_optouts (client_id);
COMMENT ON TABLE public.blade_relance_optouts IS 'Clients qui ne veulent plus de relances (blade-relance) d''un prestataire. Écrit par blade_relance_unsubscribe (lien de désinscription) ; lu par blade-relance (service_role) et par le prestataire propriétaire.';

ALTER TABLE public.blade_relance_optouts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_relance_optouts FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.blade_relance_optouts TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blade_relance_optouts TO service_role;
CREATE POLICY "Blade scoped relance optouts" ON public.blade_relance_optouts
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (public.blade_owns_provider(provider_id)) WITH CHECK (public.blade_owns_provider(provider_id));
CREATE POLICY "Providers read their own relance optouts" ON public.blade_relance_optouts
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.blade_providers p WHERE p.id = blade_relance_optouts.provider_id AND p.user_id = auth.uid()));

-- 2. Jeton de désinscription de chaque relance envoyée.
ALTER TABLE public.blade_client_relances ADD COLUMN unsub_token uuid;
ALTER TABLE public.blade_client_relances ADD CONSTRAINT blade_client_relances_unsub_token_key UNIQUE (unsub_token);
COMMENT ON COLUMN public.blade_client_relances.unsub_token IS 'Jeton aléatoire du lien de désinscription (/blade/desinscription), écrit par blade-relance ; lien porteur, jamais montré à un autre prestataire.';

-- 3. Désinscription publique par jeton.
CREATE FUNCTION public.blade_relance_unsubscribe(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public
AS $function$
DECLARE v_provider uuid; v_client uuid; v_name text;
BEGIN
  -- Jeton absent ou inconnu : même réponse, sans erreur ni indice.
  IF p_token IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  SELECT r.provider_id, r.client_id, p.display_name INTO v_provider, v_client, v_name
    FROM public.blade_client_relances r JOIN public.blade_providers p ON p.id = r.provider_id
   WHERE r.unsub_token = p_token;
  IF v_provider IS NULL THEN RETURN jsonb_build_object('ok', false); END IF;
  INSERT INTO public.blade_relance_optouts(provider_id, client_id) VALUES (v_provider, v_client)
    ON CONFLICT DO NOTHING;
  -- Seul le nom public du prestataire est renvoyé (jamais l'e-mail ni le nom du client).
  RETURN jsonb_build_object('ok', true, 'provider', v_name);
END $function$;
COMMENT ON FUNCTION public.blade_relance_unsubscribe(uuid) IS 'Lien de désinscription des relances : jeton de blade_client_relances.unsub_token -> opposition (prestataire, client). Renvoie {ok} et le nom public du prestataire seulement.';

REVOKE ALL ON FUNCTION public.blade_relance_unsubscribe(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.blade_relance_unsubscribe(uuid) TO anon, authenticated, service_role;

COMMIT;
