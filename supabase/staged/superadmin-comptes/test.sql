-- Test autonome sur copie isolée du schéma initial, session privilégiée dédiée.

-- Corps de la migration et du retour arrière repris sans les enveloppes transactionnelles.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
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


-- Données isolées, y compris les connexions. Les déclencheurs restent actifs.
CREATE TEMP TABLE controle_suppression (resultat jsonb) ON COMMIT DROP;
DO $test$
DECLARE
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid();
  visiteur uuid := gen_random_uuid(); chef uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); soi uuid := gen_random_uuid();
  ca uuid := gen_random_uuid(); cb uuid := gen_random_uuid();
  sa uuid := gen_random_uuid(); sb uuid := gen_random_uuid(); categorie uuid := gen_random_uuid();
  ra uuid := gen_random_uuid(); rb uuid := gen_random_uuid();
  fil uuid := gen_random_uuid(); photo uuid := gen_random_uuid();
  offre_a uuid := gen_random_uuid(); offre_b uuid := gen_random_uuid();
  mail_a text := ua::text || '@example.invalid'; mail_client text := visiteur::text || '@example.invalid';
  avant_b jsonb; apercu jsonb; resultat jsonb; statut text; signature text;
  fk record; col record; reste boolean; nfk int := 0; ncol int := 0;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = 'public.blade_provider_deletions'::regclass AND relrowsecurity)
    OR EXISTS (SELECT FROM pg_policy WHERE polrelid = 'public.blade_provider_deletions'::regclass)
    OR has_table_privilege('authenticated','public.blade_provider_deletions','SELECT,INSERT,UPDATE,DELETE')
    OR has_table_privilege('anon','public.blade_provider_deletions','SELECT,INSERT,UPDATE,DELETE')
    OR NOT has_column_privilege('service_role','public.blade_provider_deletions','files_purged_at','UPDATE') THEN
    RAISE EXCEPTION 'Droits du journal incorrects';
  END IF;
  FOREACH signature IN ARRAY ARRAY['public.blade_admin_delete_preview(uuid)','public.blade_admin_delete_provider(uuid,text)'] LOOP
    IF has_function_privilege('anon',signature,'EXECUTE') OR NOT has_function_privilege('authenticated',signature,'EXECUTE') THEN
      RAISE EXCEPTION 'Droits incorrects pour %', signature;
    END IF;
  END LOOP;

  INSERT INTO auth.users(id, email, raw_user_meta_data, raw_app_meta_data, aud, role, created_at, updated_at)
    SELECT u, u::text || '@example.invalid', '{}', '{}', 'authenticated', 'authenticated', now(), now()
    FROM unnest(ARRAY[ua,ub,visiteur,chef]) AS ids(u);
  INSERT INTO public.user_roles(user_id,role) VALUES (chef,'superadmin'), (ub,'admin');
  INSERT INTO public.blade_providers(id,user_id,display_name,email,status) VALUES
    (a,ua,'Salon A',mail_a,'active'), (b,ub,'Salon B',ub::text || '@example.invalid','active'),
    (soi,chef,'Salon témoin',chef::text || '@example.invalid','active');
  INSERT INTO public.clients(id,provider_id,name,email) VALUES
    (ca,a,'Client A',mail_client), (cb,b,'Client B',mail_a);
  INSERT INTO public.blade_service_categories(id,provider_id,name) VALUES (categorie,a,'Coupes');
  -- Lien facultatif inter-prestataires permis par le schéma (écriture historique).
  INSERT INTO public.services(id,provider_id,name,price,duration_minutes,is_active,category_id) VALUES
    (sa,a,'Coupe A',30,45,true,categorie), (sb,b,'Coupe B',40,60,true,categorie);
  INSERT INTO public.bookings(id,provider_id,client_id,service_id,client_name,client_email,client_phone,
                               appointment_date,appointment_time,status,total_price,deposit_paid) VALUES
    (ra,a,ca,sa,'Client A',mail_client,'0000000000',current_date+10,'10:00','confirmed',30,false),
    (gen_random_uuid(),a,ca,sa,'Client A',mail_client,'0000000000',current_date+11,'10:00','cancelled',30,false),
    (gen_random_uuid(),a,ca,sa,'Client A',mail_client,'0000000000',current_date-10,'10:00','completed',30,false),
    (rb,b,cb,sb,'Client B',mail_a,'0000000000',current_date+12,'11:00','confirmed',40,false);
  SELECT to_jsonb(t) INTO avant_b FROM public.bookings t WHERE id = rb;
  INSERT INTO public.prestations(provider_id,client_id,booking_id,name,amount) VALUES
    (a,ca,ra,'Prestation A',30), (b,cb,rb,'Prestation B',40);
  INSERT INTO public.blade_reviews(provider_id,booking_id,client_name,client_email,rating,submitted_at) VALUES
    (a,ra,'Client A',mail_client,5,now()), (b,rb,'Client B',mail_a,4,now());
  INSERT INTO public.blade_private_conversations(id,provider_a,provider_b) VALUES (fil,least(a,b),greatest(a,b));
  INSERT INTO public.blade_private_messages(conversation_id,sender_id,body,request_id) VALUES
    (fil,a,'Bonjour',gen_random_uuid()), (fil,b,'Merci',gen_random_uuid());
  INSERT INTO public.blade_message_reads(conversation_id,provider_id) VALUES (fil,a),(fil,b);
  INSERT INTO public.blade_publications(id,provider_id,service_id,title,category,kind,media_path,mime_type,size_bytes)
    VALUES (photo,a,sa,'Coupe A','Coupe','image',a::text || '/test.jpg','image/jpeg',500);
  INSERT INTO public.blade_work_likes(publication_id,actor_hash) VALUES (photo,'test');
  INSERT INTO public.blade_subscriptions(provider_id,plan,status,stripe_subscription_id) VALUES
    (a,'pro','active','sub_test_' || a), (b,'premium','active','sub_test_' || b);
  INSERT INTO public.blade_offers(id,author_id,author_name,title,body) VALUES
    (offre_a,ua,'A','Offre A','Test A'), (offre_b,ub,'B','Offre B','Test B');
  INSERT INTO public.vehicles(owner_id,label) VALUES (ua,'Test A'),(ub,'Test B');
  INSERT INTO public.blade_legacy_assignment_backup(table_name,row_id,assigned_provider_id) VALUES ('clients',ca,a);
  INSERT INTO public.blade_client_relances(provider_id,client_id,subject) VALUES (a,ca,'Test A'), (b,cb,'Test B');

  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims','{"role":"anon"}',true);
  SET LOCAL ROLE anon;
  BEGIN
    PERFORM public.blade_admin_delete_preview(a);
    RAISE EXCEPTION 'Aperçu accessible à anon';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.blade_admin_delete_provider(a,'Salon A');
    RAISE EXCEPTION 'Suppression accessible à anon';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',ub)::text,true);
  SET LOCAL ROLE authenticated;
  IF auth.uid() IS DISTINCT FROM ub THEN RAISE EXCEPTION 'Session simulée incorrecte'; END IF;
  BEGIN
    PERFORM public.blade_admin_delete_preview(a);
    RAISE EXCEPTION 'Aperçu accessible au simple admin';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.blade_admin_delete_provider(a,'Salon A');
    RAISE EXCEPTION 'Suppression accessible au simple admin';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  RESET ROLE;

  PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',chef)::text,true);
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.blade_admin_delete_provider(soi,'Salon témoin');
    RAISE EXCEPTION 'Suppression de soi-même acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM NOT LIKE '%propre compte%' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.blade_admin_delete_provider(b,'Salon B');
    RAISE EXCEPTION 'Suppression d’un admin acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM NOT LIKE '%administrateur%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  FOREACH statut IN ARRAY ARRAY['active','trialing','past_due','incomplete','unpaid'] LOOP
    UPDATE public.blade_subscriptions SET status = statut WHERE provider_id = a;
    SET LOCAL ROLE authenticated;
    apercu := public.blade_admin_delete_preview(a);
    IF apercu->>'stripe_active' IS DISTINCT FROM 'true' OR apercu->>'blocked_reason' IS NULL THEN
      RAISE EXCEPTION 'Alerte Stripe manquante pour %', statut;
    END IF;
    BEGIN
      PERFORM public.blade_admin_delete_provider(a,'Salon A');
      RAISE EXCEPTION 'Suppression malgré Stripe %', statut;
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM NOT LIKE '%Stripe%' THEN RAISE; END IF;
    END;
    RESET ROLE;
  END LOOP;
  UPDATE public.blade_subscriptions SET status = 'canceled' WHERE provider_id = a;

  -- Une cascade client ne doit jamais emporter une relance du prestataire B.
  INSERT INTO public.blade_client_relances(provider_id,client_id,subject) VALUES (b,ca,'Lien obligatoire');
  SET LOCAL ROLE authenticated;
  BEGIN
    PERFORM public.blade_admin_delete_provider(a,'Salon A');
    RAISE EXCEPTION 'Cascade tierce acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM NOT LIKE '%relance%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  DELETE FROM public.blade_client_relances WHERE provider_id = b AND client_id = ca;
  IF NOT FOUND THEN RAISE EXCEPTION 'Relance tierce perdue'; END IF;
  UPDATE public.blade_providers SET display_name = NULL WHERE id = a;
  IF public.blade_admin_delete_preview(a)->>'name' IS DISTINCT FROM mail_a THEN RAISE EXCEPTION 'Repli sur e-mail'; END IF;
  UPDATE public.blade_providers SET email = NULL WHERE id = a;
  IF public.blade_admin_delete_preview(a)->>'name' IS DISTINCT FROM a::text THEN RAISE EXCEPTION 'Repli sur UUID'; END IF;
  UPDATE public.blade_providers SET display_name = 'Salon A', email = mail_a WHERE id = a;
  SET LOCAL ROLE authenticated;
  apercu := public.blade_admin_delete_preview(a);
  IF apercu->>'blocked_reason' IS NOT NULL OR apercu->>'name' IS DISTINCT FROM 'Salon A'
    OR apercu->'counts' IS DISTINCT FROM '{"clients":1,"bookings":3,"upcoming":1,"services":1,"prestations":1,"reviews":1,"messages":2,"publications":1}'::jsonb THEN
    RAISE EXCEPTION 'Aperçu incorrect';
  END IF;
  BEGIN
    PERFORM public.blade_admin_delete_provider(a,'Salon B');
    RAISE EXCEPTION 'Confirmation incorrecte acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM NOT LIKE '%confirmation%' THEN RAISE; END IF;
  END;
  RESET ROLE;
  IF EXISTS (SELECT FROM public.blade_provider_deletions WHERE provider_id IN (a,b,soi)) THEN
    RAISE EXCEPTION 'Une tentative refusée a été journalisée';
  END IF;
  SET LOCAL ROLE authenticated;
  resultat := public.blade_admin_delete_provider(a,'   sALON a  ');
  RESET ROLE;
  SET CONSTRAINTS ALL IMMEDIATE;
  IF resultat->>'provider_id' IS DISTINCT FROM a::text OR resultat->'counts' IS DISTINCT FROM apercu->'counts'
    OR NOT EXISTS (SELECT FROM public.blade_provider_deletions WHERE provider_id = a AND deleted_by = chef
                   AND counts = apercu->'counts' AND files_purged_at IS NULL)
    OR EXISTS (SELECT FROM auth.users WHERE id = ua)
    OR EXISTS (SELECT FROM public.blade_providers WHERE id = a OR user_id = ua)
    OR EXISTS (SELECT FROM public.blade_private_conversations WHERE id = fil)
    OR EXISTS (SELECT FROM public.blade_private_messages WHERE conversation_id = fil)
    OR EXISTS (SELECT FROM public.blade_message_reads WHERE conversation_id = fil)
    OR EXISTS (SELECT FROM public.blade_work_likes WHERE publication_id = photo)
    OR EXISTS (SELECT FROM public.blade_offers WHERE author_id = ua)
    OR EXISTS (SELECT FROM public.vehicles WHERE owner_id = ua)
    OR EXISTS (SELECT FROM public.blade_legacy_assignment_backup WHERE assigned_provider_id = a)
    THEN RAISE EXCEPTION 'Suppression incomplète ou journal incorrect'; END IF;
  IF (SELECT count(*) FROM auth.users WHERE id IN (visiteur,ub,chef)) <> 3
    OR NOT EXISTS (SELECT FROM public.blade_providers WHERE id = b AND user_id = ub)
    OR NOT EXISTS (SELECT FROM public.clients WHERE id = cb AND provider_id = b AND email = mail_a)
    OR NOT EXISTS (SELECT FROM public.bookings t WHERE t.id = rb AND to_jsonb(t) = avant_b)
    OR NOT EXISTS (SELECT FROM public.services WHERE id = sb AND provider_id = b AND category_id IS NULL)
    OR NOT EXISTS (SELECT FROM public.prestations WHERE provider_id = b AND client_id = cb AND booking_id = rb)
    OR NOT EXISTS (SELECT FROM public.blade_subscriptions WHERE provider_id = b AND status = 'active')
    OR NOT EXISTS (SELECT FROM public.blade_reviews WHERE provider_id = b AND booking_id = rb AND rating = 4)
    OR NOT EXISTS (SELECT FROM public.blade_client_relances WHERE provider_id = b AND client_id = cb)
    OR NOT EXISTS (SELECT FROM public.blade_offers WHERE id = offre_b AND author_id = ub)
    OR NOT EXISTS (SELECT FROM public.vehicles WHERE owner_id = ub)
    THEN RAISE EXCEPTION 'Données tierces altérées'; END IF;

  -- Toutes les FK de public, y compris vers auth et les FK composites.
  FOR fk IN
    SELECT c.conname, c.conrelid::regclass AS enfant, c.confrelid::regclass AS parent,
           string_agg(format('e.%I IS NOT NULL',src.attname),' AND ') AS present,
           string_agg(format('e.%I = p.%I',src.attname,dst.attname),' AND ') AS jointure
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) AS k(source_id,cible_id)
    JOIN pg_attribute src ON src.attrelid = c.conrelid AND src.attnum = k.source_id
    JOIN pg_attribute dst ON dst.attrelid = c.confrelid AND dst.attnum = k.cible_id
    WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
    GROUP BY c.oid,c.conname,c.conrelid,c.confrelid
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT FROM %s e WHERE %s AND NOT EXISTS (SELECT FROM %s p WHERE %s))',
                   fk.enfant,fk.present,fk.parent,fk.jointure) INTO reste;
    IF reste THEN RAISE EXCEPTION 'FK orpheline %', fk.conname; END IF;
    nfk := nfk + 1;
  END LOOP;
  FOR col IN SELECT table_name FROM information_schema.columns
    WHERE table_schema = 'public' AND column_name = 'provider_id' AND table_name <> 'blade_provider_deletions'
  LOOP
    EXECUTE format('SELECT EXISTS (SELECT FROM public.%I WHERE provider_id = $1)', col.table_name) INTO reste USING a;
    IF reste THEN RAISE EXCEPTION 'Prestataire encore référencé dans %', col.table_name; END IF;
    ncol := ncol + 1;
  END LOOP;
  INSERT INTO pg_temp.controle_suppression VALUES (jsonb_build_object(
    'refus','anon, admin, soi-même, rôle protégé, 5 statuts Stripe, lien obligatoire, mauvais nom',
    'suppression','OK', 'tiers','OK', 'fk_verifiees',nfk, 'colonnes_provider_id',ncol, 'compteurs',apercu->'counts'));
END
$test$;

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

DO $fin$
BEGIN
  IF to_regclass('public.blade_provider_deletions') IS NOT NULL
     OR to_regprocedure('public.blade_admin_delete_preview(uuid)') IS NOT NULL
     OR to_regprocedure('public.blade_admin_delete_provider(uuid,text)') IS NOT NULL
     OR NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace
                    AND starts_with(relname, 'blade_provider_deletions_rollback_') AND relrowsecurity) THEN
    RAISE EXCEPTION 'Retour arrière incomplet';
  END IF;
END
$fin$;
SELECT resultat || '{"retour_arriere":"OK"}'::jsonb AS resume FROM pg_temp.controle_suppression;
ROLLBACK;
