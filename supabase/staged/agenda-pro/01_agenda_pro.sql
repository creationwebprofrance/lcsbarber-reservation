-- Agenda pro (/blade/pro/agenda) : le prestataire gère ses disponibilités et ses rendez-vous en cliquant.
-- APPLIQUÉ le 2026-11-30 (accord de l'utilisateur), après relecture de Cerbère et avant la mise en ligne du front.
--
-- Pourquoi : la page agenda doit lire et écrire les disponibilités (semaine type + exceptions datées)
--   et créer des rendez-vous confirmés, en une seule action atomique par clic. L'annulation reste
--   assurée par la RPC existante blade_cancel_booking(uuid) (inchangée).
-- Ce que fait le fichier (uniquement des AJOUTS ; aucune table, colonne, politique ni fonction
--   existante n'est modifiée) : 4 fonctions SECURITY DEFINER, SET search_path = public,
--   EXECUTE retiré à PUBLIC et anon, donné à authenticated et service_role :
--   1. blade_agenda_hours(p_from date, p_to date) -> jsonb (STABLE) : semaine type (plages ouvertes)
--      et exceptions datées dans [p_from, p_to] (100 jours d'écart au maximum).
--   2. blade_agenda_set_day(p_date date, p_ranges jsonb) -> integer : remplace les exceptions d'un jour
--      (NULL = retour à la semaine type, [] = fermeture, sinon 1 à 12 plages ouvertes).
--   3. blade_agenda_save_week(p_rules jsonb) -> integer : remplace toute la semaine type (42 plages max).
--   4. blade_pro_create_booking(...) -> uuid : rendez-vous CONFIRMÉ pour le prestataire connecté.
--   Toutes exigent blade_my_provider_id() non NULL (prestataire actif), sinon « Compte prestataire non actif ».
-- Deux calendriers :
--   - LCS Barber (le compte qui a le rôle superadmin, testé par has_role(auth.uid(), 'superadmin'))
--     garde ses tables historiques calendar_settings et date_overrides (sans colonne prestataire) :
--     ce sont elles que blade-booking lit pour lui. Les fonctions 1 à 3 lisent/écrivent ces tables-là.
--   - Tout autre prestataire : blade_provider_hours et blade_provider_date_overrides (provider_id).
-- Contrôles faits dans les fonctions (date_overrides et calendar_settings n'ont aucun CHECK d'heures) :
--   heures à la demi-heure, secondes 0, fin > début ou fin = 00:00 (minuit), lieu 'both' | 'domicile'
--   | 'deplacement' ('both' par défaut), pas de chevauchement de deux plages d'un même jour visant le
--   même public (interdit si l'une est 'both' ou si les lieux sont égaux ; comparaison de toutes les
--   paires, un peu plus stricte que weekError du front qui ne compare que les plages voisines).
--   Dates de « aujourd'hui » à +366 jours, aujourd'hui = (now() AT TIME ZONE 'Europe/Paris')::date.
--   Limite de 400 exceptions à venir conservée pour les tables BLADE (pas pour date_overrides de LCS).
--   Un verrou pg_advisory_xact_lock par prestataire sérialise les écritures concurrentes.
-- POINT D'ATTENTION (LCS) : blade_agenda_save_week remplace les lignes ACTIVES de calendar_settings
--   (DELETE limité par is_available, la table n'a pas de colonne prestataire, puis INSERT avec
--   is_available = true). Les lignes inactives sont conservées. Au 2026-11-30, calendar_settings contient
--   6 lignes, toutes is_available = false (donc sans effet sur les créneaux ; LCS ouvre par
--   date_overrides) :
--     dim 10:00-20:00, mar/mer/jeu/ven 09:00-18:00, sam 10:00-20:00, mode 'both', is_available false.
--   Elles ne sont donc jamais effacées par ces fonctions.
--   blade_agenda_set_day de LCS supprime de même TOUTES les lignes de date_overrides de la date choisie.
-- Rendez-vous créés par le pro : statut 'confirmed', total_price = prix de la prestation, travel_fee 0,
--   deposit_paid false, notes commençant par « Ajouté par le professionnel dans l'agenda » (repère de la
--   limite de 30 créations par prestataire sur 24 h glissantes et de 3 par adresse e-mail sur 7 jours,
--   contre l'envoi d'e-mails en masse ; aucune nouvelle colonne). Le client (e-mail obligatoire) reçoit
--   l'e-mail de confirmation par blade-notify ; send-booking-reminders ne relance aujourd'hui que les
--   réservations en attente de LCS, donc pas ces rendez-vous. Une ligne clients est créée si aucun client n'a cet e-mail (clients.email est UNIQUE sur
--   toute la base : un client existant, même d'un autre prestataire, n'est pas modifié ni rattaché).
--   Pas de contrôle des horaires d'ouverture : le pro peut placer un rendez-vous à toute demi-heure,
--   y compris passée le jour même (client présent).
-- Données personnelles : nom, téléphone, e-mail, adresse du client, écrits seulement dans bookings et
--   clients, comme une réservation en ligne ; les fonctions ne renvoient que l'id du rendez-vous.
-- Ordre : appliquer cette migration AVANT de mettre en ligne le front /blade/pro/agenda.
--   blade-booking n'est pas modifié.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'deja present : ' || n FROM unnest(ARRAY['blade_agenda_hours','blade_agenda_set_day','blade_agenda_save_week','blade_pro_create_booking']) n
--   WHERE EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (n, n || '_retire'))
--   UNION ALL
--   SELECT 'fonction absente : ' || f FROM unnest(ARRAY['public.blade_my_provider_id()','public.blade_cancel_booking(uuid)','public.has_role(uuid,app_role)']) f
--   WHERE to_regprocedure(f) IS NULL
--   UNION ALL
--   SELECT 'table absente : ' || t FROM unnest(ARRAY['blade_provider_hours','blade_provider_date_overrides','calendar_settings','date_overrides','bookings','clients','services']) t
--   WHERE to_regclass('public.' || t) IS NULL;
--
-- Retour arrière : 01_agenda_pro.rollback.sql (renomme les 4 fonctions en <nom>_retire et révoque
--   EXECUTE ; ne supprime rien, ni fonction ni donnée écrite par elles).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Garde : refuse si une version _retire existe déjà (le retour arrière ne pourrait plus renommer).
DO $g$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
             AND proname IN ('blade_agenda_hours_retire','blade_agenda_set_day_retire','blade_agenda_save_week_retire','blade_pro_create_booking_retire')) THEN
    RAISE EXCEPTION 'Des fonctions agenda _retire existent : les renommer ou les supprimer avant de réappliquer';
  END IF;
  IF to_regprocedure('public.blade_my_provider_id()') IS NULL OR to_regprocedure('public.has_role(uuid,app_role)') IS NULL
     OR to_regclass('public.blade_provider_hours') IS NULL OR to_regclass('public.blade_provider_date_overrides') IS NULL THEN
    RAISE EXCEPTION 'Prérequis absents (blade_my_provider_id, has_role, tables blade_provider_*)';
  END IF;
END $g$;

-- 1. Lecture des disponibilités -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.blade_agenda_hours(p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  pid uuid := public.blade_my_provider_id();
  legacy boolean;
  v_rules jsonb;
  v_overrides jsonb;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 100 THEN
    RAISE EXCEPTION 'Période invalide (100 jours au maximum)';
  END IF;
  legacy := public.has_role(auth.uid(), 'superadmin');

  IF legacy THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'day_of_week', c.day_of_week, 'start_time', to_char(c.start_time, 'HH24:MI'),
             'end_time', to_char(c.end_time, 'HH24:MI'), 'mode', c.mode)
           ORDER BY c.day_of_week, c.start_time, c.end_time), '[]'::jsonb)
      INTO v_rules FROM public.calendar_settings c WHERE c.is_available;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', o.id, 'date', to_char(o.date, 'YYYY-MM-DD'), 'is_available', o.is_available,
             'start_time', to_char(o.start_time, 'HH24:MI'), 'end_time', to_char(o.end_time, 'HH24:MI'), 'mode', o.mode)
           ORDER BY o.date, o.start_time NULLS FIRST, o.end_time), '[]'::jsonb)
      INTO v_overrides FROM public.date_overrides o WHERE o.date BETWEEN p_from AND p_to;
  ELSE
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'day_of_week', h.day_of_week, 'start_time', to_char(h.start_time, 'HH24:MI'),
             'end_time', to_char(h.end_time, 'HH24:MI'), 'mode', h.mode)
           ORDER BY h.day_of_week, h.start_time, h.end_time), '[]'::jsonb)
      INTO v_rules FROM public.blade_provider_hours h WHERE h.provider_id = pid;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'id', o.id, 'date', to_char(o.date, 'YYYY-MM-DD'), 'is_available', o.is_available,
             'start_time', to_char(o.start_time, 'HH24:MI'), 'end_time', to_char(o.end_time, 'HH24:MI'), 'mode', o.mode)
           ORDER BY o.date, o.start_time NULLS FIRST, o.end_time), '[]'::jsonb)
      INTO v_overrides FROM public.blade_provider_date_overrides o
     WHERE o.provider_id = pid AND o.date BETWEEN p_from AND p_to;
  END IF;

  RETURN jsonb_build_object('legacy', legacy, 'rules', v_rules, 'overrides', v_overrides);
END $function$;

-- 2. Disponibilités d'un jour ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.blade_agenda_set_day(p_date date, p_ranges jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  pid uuid := public.blade_my_provider_id();
  legacy boolean;
  today date := (now() AT TIME ZONE 'Europe/Paris')::date;
  r jsonb; t1 time; t2 time; m text;
  ss time[] := '{}'; ee time[] := '{}'; mm text[] := '{}';
  si int[] := '{}'; ei int[] := '{}';
  n int := 0; i int; j int;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF p_date IS NULL OR p_date < today OR p_date > today + 366 THEN
    RAISE EXCEPTION 'Choisis une date dans les 12 prochains mois';
  END IF;
  IF p_ranges IS NOT NULL AND jsonb_typeof(p_ranges) NOT IN ('null', 'array') THEN
    RAISE EXCEPTION 'Données invalides';
  END IF;

  -- Contrôles complets AVANT toute écriture.
  IF jsonb_typeof(p_ranges) = 'array' THEN
    IF jsonb_array_length(p_ranges) > 12 THEN RAISE EXCEPTION 'Trop de plages pour une journée (12 au maximum)'; END IF;
    FOR r IN SELECT value FROM jsonb_array_elements(p_ranges) LOOP
      IF jsonb_typeof(r) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Données invalides'; END IF;
      BEGIN
        t1 := (r->>'start_time')::time;
        t2 := (r->>'end_time')::time;
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN
        RAISE EXCEPTION 'Heure invalide : par demi-heure (09:00, 09:30…)';
      END;
      IF t1 IS NULL OR t2 IS NULL OR t1 >= '24:00'::time OR t2 >= '24:00'::time
         OR extract(minute FROM t1) NOT IN (0, 30) OR extract(second FROM t1) <> 0
         OR extract(minute FROM t2) NOT IN (0, 30) OR extract(second FROM t2) <> 0 THEN
        RAISE EXCEPTION 'Heure invalide : par demi-heure (09:00, 09:30…)';
      END IF;
      IF NOT (t2 > t1 OR t2 = '00:00'::time) THEN RAISE EXCEPTION 'La fin doit être après le début'; END IF;
      m := COALESCE(r->>'mode', 'both');
      IF m NOT IN ('both', 'domicile', 'deplacement') THEN RAISE EXCEPTION 'Lieu invalide'; END IF;
      ss := ss || t1; ee := ee || t2; mm := mm || m;
      si := si || (extract(hour FROM t1) * 60 + extract(minute FROM t1))::int;
      ei := ei || CASE WHEN t2 = '00:00'::time THEN 1440 ELSE (extract(hour FROM t2) * 60 + extract(minute FROM t2))::int END;
      n := n + 1;
    END LOOP;
    FOR i IN 1..n LOOP
      FOR j IN i + 1..n LOOP
        IF (mm[i] = 'both' OR mm[j] = 'both' OR mm[i] = mm[j]) AND si[i] < ei[j] AND si[j] < ei[i] THEN
          RAISE EXCEPTION 'Deux plages se chevauchent';
        END IF;
      END LOOP;
    END LOOP;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('blade_agenda:' || pid::text, 0));
  legacy := public.has_role(auth.uid(), 'superadmin');

  IF legacy THEN
    DELETE FROM public.date_overrides WHERE date = p_date;
  ELSE
    DELETE FROM public.blade_provider_date_overrides WHERE provider_id = pid AND date = p_date;
  END IF;

  -- NULL (SQL ou JSON) : le jour revient à la semaine type.
  IF p_ranges IS NULL OR jsonb_typeof(p_ranges) = 'null' THEN RETURN 0; END IF;

  IF NOT legacy AND (SELECT count(*) FROM public.blade_provider_date_overrides
                      WHERE provider_id = pid AND date >= today) + GREATEST(n, 1) > 400 THEN
    RAISE EXCEPTION 'Trop d''exceptions à venir (400 au maximum)';
  END IF;

  IF n = 0 THEN
    -- Tableau vide : fermeture de la journée.
    IF legacy THEN
      INSERT INTO public.date_overrides(date, is_available, start_time, end_time, mode)
      VALUES (p_date, false, NULL, NULL, 'both');
    ELSE
      INSERT INTO public.blade_provider_date_overrides(provider_id, date, is_available, start_time, end_time, mode)
      VALUES (pid, p_date, false, NULL, NULL, 'both');
    END IF;
    RETURN 0;
  END IF;

  FOR i IN 1..n LOOP
    IF legacy THEN
      INSERT INTO public.date_overrides(date, is_available, start_time, end_time, mode)
      VALUES (p_date, true, ss[i], ee[i], mm[i]);
    ELSE
      INSERT INTO public.blade_provider_date_overrides(provider_id, date, is_available, start_time, end_time, mode)
      VALUES (pid, p_date, true, ss[i], ee[i], mm[i]);
    END IF;
  END LOOP;
  RETURN n;
END $function$;

-- 3. Semaine type ---------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.blade_agenda_save_week(p_rules jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  pid uuid := public.blade_my_provider_id();
  legacy boolean;
  day_names text[] := ARRAY['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'];
  r jsonb; d int; t1 time; t2 time; m text;
  dd int[] := '{}'; ss time[] := '{}'; ee time[] := '{}'; mm text[] := '{}';
  si int[] := '{}'; ei int[] := '{}';
  n int := 0; i int; j int;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF jsonb_typeof(p_rules) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Données invalides'; END IF;
  IF jsonb_array_length(p_rules) > 42 THEN RAISE EXCEPTION 'Trop de plages horaires (42 au maximum)'; END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(p_rules) LOOP
    IF jsonb_typeof(r) IS DISTINCT FROM 'object' OR jsonb_typeof(r->'day_of_week') NOT IN ('number', 'string')
       OR (r->>'day_of_week') !~ '^[0-6]$' THEN
      RAISE EXCEPTION 'Jour invalide';
    END IF;
    d := (r->>'day_of_week')::int;
    BEGIN
      t1 := (r->>'start_time')::time;
      t2 := (r->>'end_time')::time;
    EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow OR invalid_text_representation THEN
      RAISE EXCEPTION '% : heure invalide, par demi-heure (09:00, 09:30…)', day_names[d + 1];
    END;
    IF t1 IS NULL OR t2 IS NULL OR t1 >= '24:00'::time OR t2 >= '24:00'::time
       OR extract(minute FROM t1) NOT IN (0, 30) OR extract(second FROM t1) <> 0
       OR extract(minute FROM t2) NOT IN (0, 30) OR extract(second FROM t2) <> 0 THEN
      RAISE EXCEPTION '% : heure invalide, par demi-heure (09:00, 09:30…)', day_names[d + 1];
    END IF;
    IF NOT (t2 > t1 OR t2 = '00:00'::time) THEN RAISE EXCEPTION '% : la fin doit être après le début', day_names[d + 1]; END IF;
    m := COALESCE(r->>'mode', 'both');
    IF m NOT IN ('both', 'domicile', 'deplacement') THEN RAISE EXCEPTION '% : lieu invalide', day_names[d + 1]; END IF;
    dd := dd || d; ss := ss || t1; ee := ee || t2; mm := mm || m;
    si := si || (extract(hour FROM t1) * 60 + extract(minute FROM t1))::int;
    ei := ei || CASE WHEN t2 = '00:00'::time THEN 1440 ELSE (extract(hour FROM t2) * 60 + extract(minute FROM t2))::int END;
    n := n + 1;
  END LOOP;
  FOR i IN 1..n LOOP
    FOR j IN i + 1..n LOOP
      IF dd[i] = dd[j] AND (mm[i] = 'both' OR mm[j] = 'both' OR mm[i] = mm[j]) AND si[i] < ei[j] AND si[j] < ei[i] THEN
        RAISE EXCEPTION '% : deux plages se chevauchent', day_names[dd[i] + 1];
      END IF;
    END LOOP;
  END LOOP;

  PERFORM pg_advisory_xact_lock(hashtextextended('blade_agenda:' || pid::text, 0));
  legacy := public.has_role(auth.uid(), 'superadmin');

  IF legacy THEN
    -- calendar_settings n'a pas de colonne prestataire : c'est le calendrier de LCS Barber.
    -- Seules les plages actives sont remplacées : les lignes inactives (is_available false), sans effet
    -- sur les créneaux, restent en place (relecture Cerbère du 2026-11-30).
    DELETE FROM public.calendar_settings WHERE is_available;
    FOR i IN 1..n LOOP
      INSERT INTO public.calendar_settings(day_of_week, start_time, end_time, is_available, mode)
      VALUES (dd[i], ss[i], ee[i], true, mm[i]);
    END LOOP;
  ELSE
    -- Même effet que blade_save_hours.
    DELETE FROM public.blade_provider_hours WHERE provider_id = pid;
    FOR i IN 1..n LOOP
      INSERT INTO public.blade_provider_hours(provider_id, day_of_week, start_time, end_time, mode)
      VALUES (pid, dd[i], ss[i], ee[i], mm[i]);
    END LOOP;
  END IF;
  RETURN n;
END $function$;

-- 4. Rendez-vous ajouté par le pro ----------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.blade_pro_create_booking(
  p_service uuid, p_date date, p_time time, p_name text, p_phone text, p_email text,
  p_address text DEFAULT NULL, p_notes text DEFAULT NULL)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  pid uuid := public.blade_my_provider_id();
  today date := (now() AT TIME ZONE 'Europe/Paris')::date;
  marker constant text := 'Ajouté par le professionnel dans l''agenda';
  v_price numeric;
  v_name text := trim(p_name);
  v_phone text := trim(p_phone);
  v_email text := lower(trim(p_email));
  v_address text := NULLIF(trim(p_address), '');
  v_notes text := NULLIF(trim(p_notes), '');
  out uuid;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF p_service IS NULL THEN RAISE EXCEPTION 'Choisis une prestation'; END IF;
  SELECT s.price INTO v_price FROM public.services s WHERE s.id = p_service AND s.provider_id = pid AND s.is_active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Prestation introuvable'; END IF;
  IF p_date IS NULL OR p_date < today OR p_date > today + 366 THEN
    RAISE EXCEPTION 'Choisis une date dans les 12 prochains mois';
  END IF;
  IF p_time IS NULL OR extract(minute FROM p_time) NOT IN (0, 30) OR extract(second FROM p_time) <> 0 OR p_time >= '24:00'::time THEN
    RAISE EXCEPTION 'Heure invalide : par demi-heure (09:00, 09:30…)';
  END IF;
  IF v_name IS NULL OR length(v_name) NOT BETWEEN 2 AND 80 OR v_name ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'Nom invalide (2 à 80 caractères)';
  END IF;
  IF v_phone IS NULL OR length(v_phone) NOT BETWEEN 6 AND 30 OR v_phone !~ '^[0-9 +.()-]+$' THEN
    RAISE EXCEPTION 'Téléphone invalide';
  END IF;
  IF v_email IS NULL OR v_email = '' THEN RAISE EXCEPTION 'E-mail obligatoire'; END IF;
  IF length(v_email) > 254 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR v_email ~ '[[:cntrl:]]' THEN
    RAISE EXCEPTION 'E-mail invalide';
  END IF;
  IF v_address IS NOT NULL AND (length(v_address) > 300 OR v_address ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'Adresse trop longue (300 caractères au maximum)';
  END IF;
  IF v_notes IS NOT NULL AND length(v_notes) > 500 THEN RAISE EXCEPTION 'Note trop longue (500 caractères au maximum)'; END IF;

  -- Un seul ajout à la fois par prestataire : pas de doublon sur un même créneau.
  PERFORM pg_advisory_xact_lock(hashtextextended('blade_pro_booking:' || pid::text, 0));

  IF (SELECT count(*) FROM public.bookings b
       WHERE b.provider_id = pid AND b.created_at > now() - interval '24 hours'
         AND b.notes LIKE 'Ajouté par le professionnel%') >= 30 THEN
    RAISE EXCEPTION 'Trop de rendez-vous ajoutés en 24 h (30 au maximum)';
  END IF;
  IF (SELECT count(*) FROM public.bookings b
       WHERE b.provider_id = pid AND lower(b.client_email) = v_email AND b.created_at > now() - interval '7 days'
         AND b.notes LIKE 'Ajouté par le professionnel%') >= 3 THEN
    RAISE EXCEPTION 'Trop de rendez-vous ajoutés pour ce client cette semaine (3 au maximum)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.bookings b
              WHERE b.provider_id = pid AND b.appointment_date = p_date AND b.appointment_time = p_time
                AND b.status IN ('pending', 'confirmed')) THEN
    RAISE EXCEPTION 'Ce créneau est déjà pris';
  END IF;

  INSERT INTO public.bookings(service_id, provider_id, client_name, client_email, client_phone, client_address,
                              appointment_date, appointment_time, status, total_price, travel_fee, deposit_paid, notes)
  VALUES (p_service, pid, v_name, v_email, v_phone, v_address, p_date, p_time, 'confirmed', v_price, 0, false,
          CASE WHEN v_notes IS NULL THEN marker ELSE marker || E'\n' || v_notes END)
  RETURNING id INTO out;

  -- clients.email est unique sur toute la base : on ne touche pas à un client existant.
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE lower(c.email) = v_email) THEN
    INSERT INTO public.clients(email, name, phone, address, provider_id)
    VALUES (v_email, v_name, v_phone, v_address, pid)
    ON CONFLICT (email) DO NOTHING;
  END IF;

  RETURN out;
END $function$;

REVOKE ALL ON FUNCTION public.blade_agenda_hours(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.blade_agenda_set_day(date, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.blade_agenda_save_week(jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.blade_pro_create_booking(uuid, date, time, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.blade_agenda_hours(date, date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_agenda_set_day(date, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_agenda_save_week(jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_pro_create_booking(uuid, date, time, text, text, text, text, text) TO authenticated, service_role;

COMMIT;
