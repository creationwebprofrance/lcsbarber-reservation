-- Suppression définitive d'un prestataire et de sa connexion par un superadmin.
-- Installation additive. L'appel de la RPC est irréversible, même après rollback du schéma.
-- Ne pas installer sans revue, test annulé et accord. Installer avant blade-admin et le front.
-- Contrôle préalable en lecture seule : extraire le SELECT entre les deux repères ci-dessous.
-- Zéro ligne attendue, avec public dans le search_path. Empreintes reconstituées hors base
-- depuis SCHEMA-TMP.md, lignes triées en ordre C, séparateur LF sans LF final.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public, pg_temp;

DO $garde$
DECLARE anomalie text;
BEGIN
  FOR anomalie IN
    -- Début du contrôle préalable
    SELECT 'journal existant ou archivé' WHERE EXISTS (
      SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace
      AND (relname = 'blade_provider_deletions' OR starts_with(relname, 'blade_provider_deletions_rollback_')))
    UNION ALL SELECT 'RPC déjà présente' WHERE EXISTS (
      SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('blade_admin_delete_preview', 'blade_admin_delete_provider'))
    UNION ALL SELECT signature FROM (VALUES
      ('public.is_superadmin()', '201f96f3620fa60f58c0624e7f73ee32'),
      ('public.has_role(uuid,public.app_role)', '57d0753436b86bf0ddcdf2f599d74eac')
    ) AS attendu(signature, empreinte)
    WHERE NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(signature) AND prosecdef
      AND md5(regexp_replace(btrim(prosrc, E' \n\t\r'), '[[:space:]]+', ' ', 'g')) = empreinte)
    UNION ALL SELECT 'clés étrangères ou cascades de public' WHERE (
      SELECT md5(string_agg(ligne, E'\n' ORDER BY ligne COLLATE "C")) FROM (
        SELECT format('%s %s %s', t.relname, c.conname, pg_get_constraintdef(c.oid)) AS ligne
        FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
        WHERE c.contype = 'f' AND t.relnamespace = 'public'::regnamespace
      ) AS fk
    ) IS DISTINCT FROM '0e7688f3ff92ba7e760ac19090c062ad'
    UNION ALL SELECT 'déclencheurs de public' WHERE (
      SELECT md5(string_agg(ligne, E'\n' ORDER BY ligne COLLATE "C")) FROM (
        SELECT pg_get_triggerdef(t.oid) AS ligne
        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
      ) AS trg
    ) IS DISTINCT FROM 'e1eceb6ae32f9d5f38652b5e09bca880'
    UNION ALL SELECT 'colonnes utiles ou nullabilité de public' WHERE (
      SELECT md5(string_agg(ligne, E'\n' ORDER BY ligne COLLATE "C")) FROM (
        SELECT table_name || '.' || column_name || ' ' || data_type ||
          CASE WHEN is_nullable = 'NO' THEN ' NN' ELSE '' END AS ligne
        FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN (
          'provider_id','provider_a','provider_b','sender_id','client_id','owner_id','author_id','user_id',
          'assigned_provider_id','previous_provider_id','hidden_by','booking_id','role','display_name','email',
          'stripe_subscription_id','status','appointment_date','appointment_time','service_id','category_id',
          'vehicle_id','conversation_id','card_id','offer_id','id')
      ) AS colonnes
    ) IS DISTINCT FROM '332877036e5a57d7ee78d4137ae4e72f'
    -- Fin du contrôle préalable
  LOOP
    RAISE EXCEPTION 'Installation annulée, vérifier le schéma (%).', anomalie;
  END LOOP;
END
$garde$;

-- Aucune FK vers les comptes disparus, aucun nom, contact ou détail Stripe.
CREATE TABLE public.blade_provider_deletions (
  provider_id uuid PRIMARY KEY,
  deleted_by uuid NOT NULL,
  deleted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  counts jsonb NOT NULL,
  files_purged_at timestamptz
);
ALTER TABLE public.blade_provider_deletions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_provider_deletions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE (files_purged_at) ON public.blade_provider_deletions TO service_role;

CREATE FUNCTION public.blade_admin_delete_preview(p_provider uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $preview$
DECLARE
  cible public.blade_providers%ROWTYPE;
  stripe_actif boolean;
  blocage text;
  compteurs jsonb;
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO cible FROM public.blade_providers WHERE id = p_provider;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prestataire introuvable.' USING ERRCODE = '22023';
  END IF;
  SELECT EXISTS (
    SELECT FROM public.blade_subscriptions WHERE provider_id = p_provider
      AND stripe_subscription_id IS NOT NULL
      AND status IN ('trialing','active','past_due','unpaid','incomplete')
  ) INTO stripe_actif;

  -- Les dépendances non détachables incluent les cascades qui effaceraient une ligne tierce.
  blocage := CASE
    WHEN cible.user_id = auth.uid() THEN 'Vous ne pouvez pas supprimer votre propre compte.'
    WHEN EXISTS (SELECT FROM public.user_roles WHERE user_id = cible.user_id AND role IN ('superadmin','admin'))
      OR EXISTS (SELECT FROM public.profiles WHERE user_id = cible.user_id AND role IN ('superadmin','admin'))
      THEN 'Ce compte administrateur est protégé.'
    WHEN stripe_actif THEN 'Résiliez d’abord l’abonnement Stripe et vérifiez sa fin effective pour éviter tout prélèvement.'
    WHEN NOT EXISTS (SELECT FROM auth.users WHERE id = cible.user_id)
      OR EXISTS (SELECT FROM public.blade_providers WHERE user_id = cible.user_id AND id <> p_provider)
      THEN 'La connexion est absente ou liée à plusieurs prestataires.'
    WHEN EXISTS (SELECT FROM public.bookings b JOIN public.services s ON s.id = b.service_id
                 WHERE s.provider_id = p_provider AND b.provider_id IS DISTINCT FROM p_provider)
      OR EXISTS (SELECT FROM public.blade_publications p JOIN public.services s ON s.id = p.service_id
                 WHERE s.provider_id = p_provider AND p.provider_id <> p_provider)
      THEN 'Une réservation ou une publication d’un autre compte utilise un service de ce prestataire.'
    WHEN EXISTS (SELECT FROM public.blade_reviews r JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = p_provider AND r.provider_id <> p_provider)
      OR EXISTS (SELECT FROM public.blade_trips t JOIN public.bookings b ON b.id = t.booking_id
                 WHERE b.provider_id = p_provider AND t.provider_id <> p_provider)
      THEN 'Un avis ou un trajet d’un autre compte dépend d’un rendez-vous de ce prestataire.'
    WHEN EXISTS (SELECT FROM public.blade_client_relances r JOIN public.clients c ON c.id = r.client_id
                 WHERE c.provider_id = p_provider AND r.provider_id <> p_provider)
      OR EXISTS (SELECT FROM public.blade_relance_optouts o JOIN public.clients c ON c.id = o.client_id
                 WHERE c.provider_id = p_provider AND o.provider_id <> p_provider)
      OR EXISTS (SELECT FROM public.blade_legacy_client_import i JOIN public.clients c ON c.id = i.client_id
                 WHERE c.provider_id = p_provider AND i.provider_id <> p_provider)
      THEN 'Un autre compte utilise une fiche client pour une relance, une opposition ou un import.'
    WHEN EXISTS (SELECT FROM public.blade_loyalty_events e JOIN public.blade_loyalty_cards c ON c.id = e.card_id
                 WHERE c.provider_id = p_provider AND e.provider_id <> p_provider)
      THEN 'Un autre compte utilise une carte de fidélité de ce prestataire.'
    WHEN EXISTS (SELECT FROM public.blade_offer_replies r JOIN public.blade_offers o ON o.id = r.offer_id
                 WHERE o.author_id = cible.user_id AND r.author_id <> cible.user_id)
      THEN 'Une offre de ce prestataire contient une réponse d’un autre compte.'
  END;

  SELECT jsonb_build_object(
    'clients', (SELECT count(*) FROM public.clients WHERE provider_id = p_provider),
    'bookings', count(*),
    'upcoming', count(*) FILTER (WHERE b.status NOT IN ('cancelled','canceled')
      AND (b.appointment_date + b.appointment_time) AT TIME ZONE 'Europe/Paris' > statement_timestamp()),
    'services', (SELECT count(*) FROM public.services WHERE provider_id = p_provider),
    'prestations', (SELECT count(*) FROM public.prestations WHERE provider_id = p_provider),
    'reviews', (SELECT count(*) FROM public.blade_reviews WHERE provider_id = p_provider)
      + (SELECT count(*) FROM public.reviews r JOIN public.bookings a ON a.id = r.booking_id
         WHERE a.provider_id = p_provider),
    'messages', (SELECT count(*) FROM public.blade_private_messages m
      JOIN public.blade_private_conversations c ON c.id = m.conversation_id
      WHERE p_provider IN (c.provider_a,c.provider_b) OR m.sender_id = p_provider),
    'publications', (SELECT count(*) FROM public.blade_publications WHERE provider_id = p_provider)
  ) INTO compteurs FROM public.bookings b WHERE b.provider_id = p_provider;

  RETURN jsonb_build_object(
    'name', coalesce(nullif(btrim(cible.display_name), ''), nullif(btrim(cible.email), ''), p_provider::text),
    'counts', compteurs, 'stripe_active', stripe_actif, 'blocked_reason', blocage);
END
$preview$;
REVOKE ALL ON FUNCTION public.blade_admin_delete_preview(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_delete_preview(uuid) TO authenticated;

CREATE FUNCTION public.blade_admin_delete_provider(p_provider uuid, p_confirm_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET lock_timeout = '5s'
AS $suppression$
DECLARE
  titulaire uuid;
  apercu jsonb;
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  SELECT user_id INTO titulaire FROM public.blade_providers WHERE id = p_provider FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prestataire introuvable.' USING ERRCODE = '22023';
  END IF;
  -- Les verrous parent bloquent les nouvelles références FK. Protéger également les
  -- changements de rôle, d'abonnement et de propriétaire sans changement de la FK enfant.
  PERFORM FROM auth.users WHERE id = titulaire FOR UPDATE;
  PERFORM FROM public.user_roles WHERE user_id = titulaire FOR UPDATE;
  PERFORM FROM public.profiles WHERE user_id = titulaire FOR UPDATE;
  PERFORM FROM public.blade_subscriptions WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.clients WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.services WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.prestations WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.bookings WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_publications WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_loyalty_cards WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_private_conversations WHERE p_provider IN (provider_a,provider_b) FOR UPDATE;
  PERFORM FROM public.blade_reviews WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_trips WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_client_relances WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_relance_optouts WHERE provider_id = p_provider FOR UPDATE;
  PERFORM FROM public.blade_loyalty_events WHERE provider_id = p_provider FOR UPDATE;

  -- Ces liens sans FK ne prennent aucun verrou sur le parent. Sérialiser leurs
  -- écritures jusqu'à la fin de la transaction, y compris si aucune ligne n'existe.
  -- Le verrou de ligne sur les véhicules bloque aussi les nouveaux trajets par FK.
  LOCK TABLE public.blade_offers, public.blade_offer_replies, public.vehicles,
    public.blade_legacy_client_import, public.blade_legacy_assignment_backup, public.booking_requests
    IN SHARE ROW EXCLUSIVE MODE;
  PERFORM FROM public.vehicles WHERE owner_id = titulaire FOR UPDATE;

  -- Recalcul complet sous verrou, sans faire confiance à l'aperçu du navigateur.
  apercu := public.blade_admin_delete_preview(p_provider);
  IF apercu->>'blocked_reason' IS NOT NULL THEN
    RAISE EXCEPTION '%', apercu->>'blocked_reason' USING ERRCODE = '22023';
  END IF;
  IF lower(btrim(p_confirm_name)) IS DISTINCT FROM lower(apercu->>'name') THEN
    RAISE EXCEPTION 'Le nom de confirmation ne correspond pas.' USING ERRCODE = '22023';
  END IF;

  -- Conversation indivisible. Les lectures des deux participants en font partie.
  DELETE FROM public.blade_message_reads WHERE provider_id = p_provider OR conversation_id IN (
    SELECT id FROM public.blade_private_conversations WHERE p_provider IN (provider_a,provider_b));
  DELETE FROM public.blade_private_messages WHERE sender_id = p_provider OR conversation_id IN (
    SELECT id FROM public.blade_private_conversations WHERE p_provider IN (provider_a,provider_b));
  DELETE FROM public.blade_private_conversations WHERE p_provider IN (provider_a,provider_b);
  DELETE FROM public.blade_offer_replies WHERE author_id = titulaire;
  DELETE FROM public.blade_offers WHERE author_id = titulaire;
  DELETE FROM public.blade_public_profiles WHERE provider_id = p_provider;
  DELETE FROM public.blade_publications WHERE provider_id = p_provider; -- cascade blade_work_likes

  -- Les trajets seraient seulement détachés par la FK vehicles. Supprimer d'abord
  -- ceux du titulaire, avec leurs étapes. Les FK dépenses/trajets et événements/règles
  -- d'un autre véhicule utilisent SET NULL. Un trajet sans véhicule n'a pas de propriétaire certain.
  DELETE FROM public.vehicle_trips WHERE vehicle_id IN (SELECT id FROM public.vehicles WHERE owner_id = titulaire);
  DELETE FROM public.vehicles WHERE owner_id = titulaire;

  DELETE FROM public.blade_client_relances WHERE provider_id = p_provider;
  DELETE FROM public.blade_legacy_client_import WHERE provider_id = p_provider;
  DELETE FROM public.client_merges WHERE provider_id = p_provider;
  DELETE FROM public.email_templates WHERE provider_id = p_provider;
  DELETE FROM public.pricing_settings WHERE provider_id = p_provider;
  DELETE FROM public.prestations WHERE provider_id = p_provider;

  -- blade_validate_links revalide les DEUX liens d'une prestation à chaque UPDATE.
  -- Les détacher ensemble en laissant les données de l'autre prestataire en place.
  UPDATE public.prestations AS p SET
    client_id = CASE WHEN p.client_id IN (SELECT id FROM public.clients WHERE provider_id = p_provider)
                     THEN NULL ELSE p.client_id END,
    booking_id = CASE WHEN p.booking_id IN (SELECT id FROM public.bookings WHERE provider_id = p_provider)
                      THEN NULL ELSE p.booking_id END
  WHERE p.provider_id IS DISTINCT FROM p_provider
    AND (p.client_id IN (SELECT id FROM public.clients WHERE provider_id = p_provider)
      OR p.booking_id IN (SELECT id FROM public.bookings WHERE provider_id = p_provider));
  UPDATE public.bookings AS b SET client_id = NULL
    WHERE b.provider_id IS DISTINCT FROM p_provider
      AND b.client_id IN (SELECT id FROM public.clients WHERE provider_id = p_provider);

  -- Les avis historiques et demandes en attente n'ont pas de provider_id.
  DELETE FROM public.reviews WHERE booking_id IN (SELECT id FROM public.bookings WHERE provider_id = p_provider);
  DELETE FROM public.pending_bookings WHERE service_id IN (SELECT id FROM public.services WHERE provider_id = p_provider);
  -- Cascades vérifiées ci-dessus sur blade_reviews, blade_trips et blade_relance_optouts.
  -- vehicle_trips et vehicle_trip_legs gardent leur historique (booking_id SET NULL).
  DELETE FROM public.bookings WHERE provider_id = p_provider;
  DELETE FROM public.clients WHERE provider_id = p_provider;
  DELETE FROM public.services WHERE provider_id = p_provider;

  DELETE FROM public.blade_legacy_assignment_backup WHERE assigned_provider_id = p_provider;
  UPDATE public.blade_legacy_assignment_backup SET previous_provider_id = NULL WHERE previous_provider_id = p_provider;
  -- Demandes client historiques globales, sans propriétaire BLADE. slot_requests.user_id est obligatoire.
  UPDATE public.booking_requests SET user_id = NULL WHERE user_id = titulaire;
  UPDATE public.blade_media_comments SET hidden_by = NULL WHERE hidden_by = titulaire;

  -- Le reste suit les cascades du prestataire (dont catégories avec SET NULL des services tiers)
  -- et de la connexion (profils, rôles, réactions). Aucun rapprochement de clients par e-mail.
  DELETE FROM public.blade_providers WHERE id = p_provider AND user_id = titulaire;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Le prestataire a changé. Rechargez l’aperçu.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM auth.users WHERE id = titulaire;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Impossible de supprimer la connexion.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.blade_provider_deletions (provider_id, deleted_by, counts)
    VALUES (p_provider, auth.uid(), apercu->'counts');
  RETURN jsonb_build_object('provider_id', p_provider, 'counts', apercu->'counts');
EXCEPTION
  WHEN foreign_key_violation THEN
    RAISE EXCEPTION 'Une dépendance obligatoire empêche la suppression. Aucune modification effectuée.'
      USING ERRCODE = '22023';
  WHEN raise_exception THEN
    RAISE EXCEPTION 'Une liaison de données est incohérente. Aucune modification effectuée.'
      USING ERRCODE = '22023';
END
$suppression$;
REVOKE ALL ON FUNCTION public.blade_admin_delete_provider(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_admin_delete_provider(uuid,text) TO authenticated;

COMMIT;
