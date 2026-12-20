-- Test autonome à exécuter en session SQL privilégiée dédiée, sur une copie de test.
-- Requiert deux prestataires actifs distincts, dont un visible. Aucun COMMIT.
-- Corps exacts de 01 et de son retour, sans leurs enveloppes transactionnelles.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TEMP TABLE duree_avant ON COMMIT DROP AS
SELECT oid, md5(replace(pg_get_functiondef(oid), chr(13), '')) AS empreinte,
       ARRAY(SELECT a::text FROM unnest(proacl) a ORDER BY 1) AS droits
FROM pg_proc WHERE oid IN (
  'public.blade_public_page(uuid)'::regprocedure,
  'public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure,
  'public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)'::regprocedure,
  'public.blade_public_busy(uuid,date,date)'::regprocedure
);

DO $avant$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM '5558953c76da7da2b7cb11ba54d7a816'
     OR md5(replace(pg_get_functiondef('public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'e5c5bd58e3c17c7cb74b62026b13226b'
     OR md5(replace(pg_get_functiondef('public.blade_public_busy(uuid,date,date)'::regprocedure), chr(13), '')) IS DISTINCT FROM '531201215e99a07521fc63c4a76aef38' THEN
    RAISE EXCEPTION 'Durée sur place : définitions RPC inattendues (avant). Vérifier la base.';
  END IF;
END
$avant$;

-- Aucune réécriture des lignes LCS. La durée historique est validée à 1..1440
-- par blade_save_record, sans CHECK de table. La surcharge seule est limitée à 5..600.
ALTER TABLE public.services ADD COLUMN duration_domicile_minutes integer
  CONSTRAINT services_duration_domicile_minutes_check
  CHECK (duration_domicile_minutes IS NULL OR duration_domicile_minutes BETWEEN 5 AND 600);

-- Durée retenue à la réservation, indépendante des futures modifications de prestation.
-- Pas de déduction du lieu depuis les notes ou l'adresse des anciennes réservations.
ALTER TABLE public.bookings ADD COLUMN blade_duration_minutes integer
  CONSTRAINT bookings_blade_duration_minutes_check CHECK (blade_duration_minutes BETWEEN 1 AND 1440);

-- Source : supabase/migrations/20261218120000_blade_carte_tous_pros.sql
CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := COALESCE(p_provider, public.blade_lcs_provider_id()); pr record; pg jsonb; is_lcs boolean; v_locked boolean;
  is_owner boolean := pid IS NOT DISTINCT FROM public.blade_my_provider_id();
  checklist jsonb; is_complete boolean;
BEGIN
  SELECT id, display_name, trades INTO pr FROM public.blade_providers WHERE id = pid AND status = 'active'
    AND (opt_searchable OR is_owner);
  IF pr.id IS NULL THEN RETURN NULL; END IF;
  checklist := public.blade_profile_checklist(pid);
  is_complete := COALESCE((checklist->>'complete')::boolean, false);
  is_lcs := pid = public.blade_lcs_provider_id();
  SELECT CASE WHEN p.salon_address_visible THEN to_jsonb(p) - 'provider_id'
              ELSE to_jsonb(p) - 'provider_id' - 'salon_address' END INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
  -- Vitrine et Salon : plan Premium. Sinon les visiteurs voient le modèle classique, sans réécrire la donnée ;
  -- le propriétaire garde la vraie valeur (son éditeur la renvoie telle quelle et ne l'efface pas).
  v_locked := COALESCE(pg->>'layout' IN ('vitrine','salon') AND public.blade_effective_plan(pid) <> 'premium', false);
  IF v_locked AND pid IS DISTINCT FROM public.blade_my_provider_id() THEN pg := jsonb_set(pg, '{layout}', '"classique"'); END IF;
  RETURN jsonb_build_object(
    'provider_id', pid, 'name', COALESCE(pr.display_name, 'Professionnel'), 'is_lcs', is_lcs, 'page', pg,
    'is_premium', public.blade_effective_plan(pid) = 'premium', 'layout_locked', v_locked, 'trades', pr.trades,
    'complete', is_complete, 'bookable', COALESCE((checklist->>'services')::boolean, false),
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'duration_minutes', s.duration_minutes, 'duration_domicile_minutes', s.duration_domicile_minutes, 'category_id', s.category_id) ORDER BY s.price)
                 FROM public.services s WHERE s.provider_id = pid AND s.is_active AND (is_owner OR is_complete OR s.price > 0)), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.position, c.name)
                 FROM public.blade_service_categories c WHERE c.provider_id = pid
                 AND EXISTS (SELECT 1 FROM public.services s WHERE s.category_id = c.id AND s.provider_id = pid AND s.is_active AND (is_owner OR is_complete OR s.price > 0))), '[]'::jsonb),
    'reviews', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.created_at DESC) FROM (
                 SELECT r.created_at, jsonb_build_object('id', r.id, 'client_name', r.client_name, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at) AS x
                 FROM public.reviews r LEFT JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = pid OR (r.booking_id IS NULL AND is_lcs) ORDER BY r.created_at DESC LIMIT 30) t), '[]'::jsonb),
    'hours', CASE WHEN is_lcs THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('day_of_week', c.day_of_week, 'start_time', c.start_time, 'end_time', c.end_time, 'mode', c.mode) ORDER BY c.day_of_week, c.start_time)
                 FROM public.calendar_settings c WHERE c.is_available), '[]'::jsonb) ELSE '[]'::jsonb END);
END $function$;
REVOKE EXECUTE ON FUNCTION public.blade_public_page(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_public_page(uuid) TO anon, authenticated, service_role;

-- Source : supabase/staged/categories-prestations/01_categories_prestations.sql
CREATE OR REPLACE FUNCTION public.blade_save_record(p_provider uuid, p_entity text, p_id uuid, p_values jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE rid uuid; cid uuid; bid uuid; v_cat uuid;
BEGIN
 IF NOT public.blade_owns_provider(p_provider) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
 rid:=COALESCE(p_id,gen_random_uuid());
 IF p_entity='service' THEN
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR NOT (p_values ? 'price') OR NOT (p_values ? 'duration_minutes') OR (p_values->>'price')::numeric<0 OR (p_values->>'price')::text IN ('NaN','Infinity','-Infinity') OR (p_values->>'duration_minutes')::int NOT BETWEEN 1 AND 1440 THEN RAISE EXCEPTION 'Invalid service'; END IF;
  v_cat:=NULLIF(p_values->>'category_id','')::uuid;
  IF v_cat IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.blade_service_categories WHERE id=v_cat AND provider_id=p_provider) THEN RAISE EXCEPTION 'Category not owned'; END IF;
  IF p_id IS NULL THEN INSERT INTO public.services(id,provider_id,name,description,price,duration_minutes,duration_domicile_minutes,is_active,category_id) VALUES(rid,p_provider,trim(p_values->>'name'),p_values->>'description',(p_values->>'price')::numeric,(p_values->>'duration_minutes')::int,NULLIF(p_values->>'duration_domicile_minutes','')::int,(p_values->>'is_active')::boolean,v_cat);
  ELSE UPDATE public.services SET name=trim(p_values->>'name'),description=p_values->>'description',price=(p_values->>'price')::numeric,duration_minutes=(p_values->>'duration_minutes')::int,
    duration_domicile_minutes=CASE WHEN p_values ? 'duration_domicile_minutes' THEN NULLIF(p_values->>'duration_domicile_minutes','')::int ELSE duration_domicile_minutes END,
    is_active=(p_values->>'is_active')::boolean,category_id=CASE WHEN p_values ? 'category_id' THEN v_cat ELSE category_id END WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF; END IF;
 ELSIF p_entity='price' THEN
  IF (p_values->>'price')::numeric<0 OR (p_values->>'price') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid price'; END IF;
  UPDATE public.services SET price=(p_values->>'price')::numeric WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF;
 ELSIF p_entity='pricing' THEN
  IF NOT (p_values ? 'setting_value') OR (p_values->>'setting_value')::numeric<0 OR (p_values->>'setting_value') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid value'; END IF;
  IF EXISTS(SELECT 1 FROM public.pricing_settings WHERE id=rid AND setting_key='travel_interval_minutes') AND (p_values->>'setting_value')::numeric<=0 THEN RAISE EXCEPTION 'Interval must be positive'; END IF;
  UPDATE public.pricing_settings SET setting_value=(p_values->>'setting_value')::numeric WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Rule not owned'; END IF;
 ELSIF p_entity='template' THEN
  IF length(p_values->>'subject') NOT BETWEEN 1 AND 300 OR length(p_values->>'html_content')>100000 THEN RAISE EXCEPTION 'Invalid template'; END IF;
  UPDATE public.email_templates SET subject=p_values->>'subject',html_content=p_values->>'html_content' WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Template not owned'; END IF;
 ELSIF p_entity='client' THEN
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR (p_values->>'unpaid_amount')::numeric<0 THEN RAISE EXCEPTION 'Invalid client'; END IF;
  UPDATE public.clients SET name=trim(p_values->>'name'),phone=p_values->>'phone',address=p_values->>'address',is_blacklisted=(p_values->>'is_blacklisted')::boolean,unpaid_amount=(p_values->>'unpaid_amount')::numeric WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Client not owned'; END IF;
 ELSIF p_entity='work' THEN
  cid:=NULLIF(p_values->>'client_id','')::uuid; bid:=NULLIF(p_values->>'booking_id','')::uuid;
  IF cid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.clients WHERE id=cid AND provider_id=p_provider) THEN RAISE EXCEPTION 'Client not owned'; END IF;
  IF bid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=bid AND provider_id=p_provider AND (cid IS NULL OR client_id=cid)) THEN RAISE EXCEPTION 'Booking/client mismatch'; END IF;
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR (p_values->>'amount')::numeric<0 OR (p_values->>'amount') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid realization'; END IF;
  INSERT INTO public.prestations(id,provider_id,name,client_name,client_id,booking_id,amount,prestation_date,notes) VALUES(rid,p_provider,trim(p_values->>'name'),(SELECT name FROM public.clients WHERE id=cid),cid,bid,(p_values->>'amount')::numeric,(p_values->>'prestation_date')::date,p_values->>'notes');
 ELSE RAISE EXCEPTION 'Unknown action'; END IF;
 RETURN rid;
END; $function$;
REVOKE EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) TO authenticated;

-- Source : supabase/staged/agenda-pro/01_agenda_pro.sql
CREATE OR REPLACE FUNCTION public.blade_pro_create_booking(p_service uuid, p_date date, p_time time without time zone, p_name text, p_phone text, p_email text, p_address text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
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
  v_duration integer;
  v_name text := trim(p_name);
  v_phone text := trim(p_phone);
  v_email text := lower(trim(p_email));
  v_address text := NULLIF(trim(p_address), '');
  v_notes text := NULLIF(trim(p_notes), '');
  out uuid;
BEGIN
  IF pid IS NULL THEN RAISE EXCEPTION 'Compte prestataire non actif'; END IF;
  IF p_service IS NULL THEN RAISE EXCEPTION 'Choisis une prestation'; END IF;
  SELECT s.price, coalesce(CASE WHEN v_address IS NULL THEN s.duration_domicile_minutes END,
                           CASE WHEN s.duration_minutes > 0 THEN s.duration_minutes ELSE 30 END)
    INTO v_price, v_duration FROM public.services s WHERE s.id = p_service AND s.provider_id = pid AND s.is_active;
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
                              appointment_date, appointment_time, status, total_price, travel_fee, deposit_paid, blade_duration_minutes, notes)
  VALUES (p_service, pid, v_name, v_email, v_phone, v_address, p_date, p_time, 'confirmed', v_price, 0, false, v_duration,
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
REVOKE EXECUTE ON FUNCTION public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text) TO authenticated, service_role;

-- Source : supabase/migrations/20261216150000_blade_indisponibilites.sql
CREATE OR REPLACE FUNCTION public.blade_public_busy(p_provider uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  -- Même destinataire que LCS_PROVIDER_USER dans _shared/slot-requests.ts.
  lcs uuid := (SELECT id FROM public.blade_providers
    WHERE user_id = 'da0b2f45-1ee1-441e-a06d-3bd046615ca8' AND status = 'active');
  pid uuid := coalesce(p_provider, lcs);
  legacy boolean;
  lo timestamptz;
  hi timestamptz;
  busy jsonb;
  days jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
     OR p_to < p_from OR p_to - p_from >= 62 THEN
    RAISE EXCEPTION 'Choisis une période de 1 à 62 jours.' USING ERRCODE = '22023';
  END IF;
  -- Seul LCS a le calendrier des demandes : on n'expose pas l'emploi du temps des autres pros.
  IF pid IS NULL OR pid IS DISTINCT FROM lcs THEN
    RAISE EXCEPTION 'Prestataire indisponible' USING ERRCODE = '42501';
  END IF;
  SELECT public.has_role(p.user_id, 'superadmin') INTO legacy FROM public.blade_providers p WHERE p.id = pid;
  lo := p_from::timestamp AT TIME ZONE 'Europe/Paris';
  hi := (p_to + 1)::timestamp AT TIME ZONE 'Europe/Paris';

  -- Intervalles semi-ouverts, bornés aux jours demandés, sans distinction de provenance.
  WITH appointments AS (
    SELECT (b.appointment_date + b.appointment_time) AT TIME ZONE 'Europe/Paris' AS a,
           make_interval(mins => coalesce(b.blade_duration_minutes, nullif(s.duration_minutes, 0), 30)) AS duration
    FROM public.bookings b LEFT JOIN public.services s ON s.id = b.service_id AND s.provider_id = pid
    WHERE b.provider_id = pid AND b.status <> 'cancelled' AND b.appointment_date BETWEEN p_from - 1 AND p_to
  ), occupied AS (
    SELECT starts_at AS a, ends_at AS b FROM public.blade_provider_unavailability WHERE provider_id = pid
    UNION ALL SELECT a, a + duration FROM appointments
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('starts_at', greatest(a, lo), 'ends_at', least(b, hi))
           ORDER BY a, b), '[]'::jsonb) INTO busy FROM occupied WHERE a < hi AND b > lo;

  -- slotsForDate : les exceptions horaires remplacent toute la semaine type pour le jour.
  -- Une fermeture par mode prime ensuite. Déplier "both" pour garder un seul mode par plage.
  WITH dates AS (
    SELECT p_from + i AS d FROM generate_series(0, p_to - p_from) i
  ), weekly AS (
    SELECT day_of_week, start_time, end_time, mode FROM public.calendar_settings WHERE legacy AND is_available
    UNION ALL SELECT day_of_week, start_time, end_time, mode FROM public.blade_provider_hours
      WHERE NOT legacy AND provider_id = pid
  ), exceptions AS (
    SELECT date, start_time, end_time, mode, is_available FROM public.date_overrides
      WHERE legacy AND date BETWEEN p_from AND p_to
    UNION ALL SELECT date, start_time, end_time, mode, is_available FROM public.blade_provider_date_overrides
      WHERE NOT legacy AND provider_id = pid AND date BETWEEN p_from AND p_to
  ), timed AS (
    SELECT date AS d, start_time, end_time, mode FROM exceptions
      WHERE is_available AND start_time IS NOT NULL AND end_time IS NOT NULL
  ), openings AS (
    SELECT d, start_time, end_time, mode FROM timed
    UNION ALL SELECT x.d, w.start_time, w.end_time, w.mode FROM dates x
      JOIN weekly w ON w.day_of_week = extract(dow FROM x.d)
      WHERE NOT EXISTS (SELECT 1 FROM timed t WHERE t.d = x.d)
  ), ranges AS (
    SELECT DISTINCT o.d, o.start_time, o.end_time, m.mode FROM openings o
      JOIN (VALUES ('domicile'), ('deplacement')) m(mode) ON o.mode IN ('both', m.mode)
      WHERE NOT EXISTS (SELECT 1 FROM exceptions e WHERE e.date = o.d AND NOT e.is_available
                        AND e.start_time IS NULL AND e.mode IN ('both', m.mode))
  )
  SELECT jsonb_agg(jsonb_build_object('date', x.d, 'ranges', coalesce((
    SELECT jsonb_agg(jsonb_build_object('start', to_char(r.start_time, 'HH24:MI'),
      'end', to_char(r.end_time, 'HH24:MI'), 'mode', r.mode) ORDER BY r.start_time, r.end_time, r.mode)
    FROM ranges r WHERE r.d = x.d
  ), '[]'::jsonb)) ORDER BY x.d) INTO days FROM dates x;
  RETURN jsonb_build_object('busy', busy, 'days', days);
END $function$;
REVOKE EXECUTE ON FUNCTION public.blade_public_busy(uuid,date,date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_public_busy(uuid,date,date) TO anon, authenticated, service_role;

DO $apres$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM '433ef2c40fefbdedb959740fffb3852c'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'a8e6c7115ec3cfb30632b673d9377460'
     OR md5(replace(pg_get_functiondef('public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)'::regprocedure), chr(13), '')) IS DISTINCT FROM '4dc9d611425857817484979dc206598c'
     OR md5(replace(pg_get_functiondef('public.blade_public_busy(uuid,date,date)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'a6f5bb1e3348e2b5ede6f6523b2e1d2a' THEN
    RAISE EXCEPTION 'Durée sur place : définitions RPC inattendues (apres). Vérifier la base.';
  END IF;
END
$apres$;

DO $test$
DECLARE
  a record;
  b record;
  sid uuid;
  bad int;
  got jsonb;
  vals jsonb := '{"name":"Test durée BLADE","duration_minutes":45,"price":20,"is_active":true}';
BEGIN
  SELECT id, user_id INTO STRICT a FROM public.blade_providers
    WHERE status='active' AND opt_searchable ORDER BY id LIMIT 1;
  SELECT id, user_id INTO STRICT b FROM public.blade_providers
    WHERE status='active' AND user_id <> a.user_id ORDER BY id LIMIT 1;
  IF has_function_privilege('anon','public.blade_save_record(uuid,text,uuid,jsonb)','EXECUTE')
    OR has_function_privilege('anon','public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)','EXECUTE')
    OR NOT has_function_privilege('anon','public.blade_public_page(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Droits RPC inattendus';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',a.user_id,'role','authenticated')::text, true);
  sid := public.blade_save_record(a.id,'service',NULL,vals || '{"duration_domicile_minutes":30}'::jsonb);
  PERFORM public.blade_save_record(a.id,'service',sid,vals);
  IF NOT (public.blade_provider_bundle()->'services' @> jsonb_build_array(
    jsonb_build_object('id',sid,'duration_minutes',45,'duration_domicile_minutes',30))) IS TRUE THEN
    RAISE EXCEPTION 'Valeur absente du compte A après mise à jour sans la clé';
  END IF;

  PERFORM set_config('request.jwt.claims','{}',true);
  SELECT s INTO got FROM jsonb_array_elements(public.blade_public_page(a.id)->'services') AS x(s)
    WHERE s->>'id'=sid::text;
  IF got->'duration_domicile_minutes' IS DISTINCT FROM '30'::jsonb
    OR got->'duration_minutes' IS DISTINCT FROM '45'::jsonb THEN
    RAISE EXCEPTION 'Durées publiques incorrectes';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',b.user_id,'role','authenticated')::text, true);
  BEGIN
    PERFORM public.blade_save_record(b.id,'service',sid,vals || '{"duration_domicile_minutes":50}'::jsonb);
    RAISE EXCEPTION 'B a pu modifier la prestation de A';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Service not owned' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',a.user_id,'role','authenticated')::text, true);
  FOREACH bad IN ARRAY ARRAY[4,601] LOOP
    BEGIN
      UPDATE public.services SET duration_domicile_minutes=bad WHERE id=sid;
      RAISE EXCEPTION 'Hors bornes accepté : %', bad;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  PERFORM public.blade_save_record(a.id,'service',sid,vals || '{"duration_domicile_minutes":null}'::jsonb);
  IF NOT EXISTS (SELECT FROM public.services WHERE id=sid AND duration_domicile_minutes IS NULL AND duration_minutes=45) THEN
    RAISE EXCEPTION 'Effacement incorrect';
  END IF;
END
$test$;

DO $avant$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM '433ef2c40fefbdedb959740fffb3852c'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'a8e6c7115ec3cfb30632b673d9377460'
     OR md5(replace(pg_get_functiondef('public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)'::regprocedure), chr(13), '')) IS DISTINCT FROM '4dc9d611425857817484979dc206598c'
     OR md5(replace(pg_get_functiondef('public.blade_public_busy(uuid,date,date)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'a6f5bb1e3348e2b5ede6f6523b2e1d2a' THEN
    RAISE EXCEPTION 'Durée sur place : définitions RPC inattendues (avant). Vérifier la base.';
  END IF;
END
$avant$;

-- Source : supabase/migrations/20261218120000_blade_carte_tous_pros.sql
CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := COALESCE(p_provider, public.blade_lcs_provider_id()); pr record; pg jsonb; is_lcs boolean; v_locked boolean;
  is_owner boolean := pid IS NOT DISTINCT FROM public.blade_my_provider_id();
  checklist jsonb; is_complete boolean;
BEGIN
  SELECT id, display_name, trades INTO pr FROM public.blade_providers WHERE id = pid AND status = 'active'
    AND (opt_searchable OR is_owner);
  IF pr.id IS NULL THEN RETURN NULL; END IF;
  checklist := public.blade_profile_checklist(pid);
  is_complete := COALESCE((checklist->>'complete')::boolean, false);
  is_lcs := pid = public.blade_lcs_provider_id();
  SELECT CASE WHEN p.salon_address_visible THEN to_jsonb(p) - 'provider_id'
              ELSE to_jsonb(p) - 'provider_id' - 'salon_address' END INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
  -- Vitrine et Salon : plan Premium. Sinon les visiteurs voient le modèle classique, sans réécrire la donnée ;
  -- le propriétaire garde la vraie valeur (son éditeur la renvoie telle quelle et ne l'efface pas).
  v_locked := COALESCE(pg->>'layout' IN ('vitrine','salon') AND public.blade_effective_plan(pid) <> 'premium', false);
  IF v_locked AND pid IS DISTINCT FROM public.blade_my_provider_id() THEN pg := jsonb_set(pg, '{layout}', '"classique"'); END IF;
  RETURN jsonb_build_object(
    'provider_id', pid, 'name', COALESCE(pr.display_name, 'Professionnel'), 'is_lcs', is_lcs, 'page', pg,
    'is_premium', public.blade_effective_plan(pid) = 'premium', 'layout_locked', v_locked, 'trades', pr.trades,
    'complete', is_complete, 'bookable', COALESCE((checklist->>'services')::boolean, false),
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'duration_minutes', s.duration_minutes, 'category_id', s.category_id) ORDER BY s.price)
                 FROM public.services s WHERE s.provider_id = pid AND s.is_active AND (is_owner OR is_complete OR s.price > 0)), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.position, c.name)
                 FROM public.blade_service_categories c WHERE c.provider_id = pid
                 AND EXISTS (SELECT 1 FROM public.services s WHERE s.category_id = c.id AND s.provider_id = pid AND s.is_active AND (is_owner OR is_complete OR s.price > 0))), '[]'::jsonb),
    'reviews', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.created_at DESC) FROM (
                 SELECT r.created_at, jsonb_build_object('id', r.id, 'client_name', r.client_name, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at) AS x
                 FROM public.reviews r LEFT JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = pid OR (r.booking_id IS NULL AND is_lcs) ORDER BY r.created_at DESC LIMIT 30) t), '[]'::jsonb),
    'hours', CASE WHEN is_lcs THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('day_of_week', c.day_of_week, 'start_time', c.start_time, 'end_time', c.end_time, 'mode', c.mode) ORDER BY c.day_of_week, c.start_time)
                 FROM public.calendar_settings c WHERE c.is_available), '[]'::jsonb) ELSE '[]'::jsonb END);
END $function$;
REVOKE EXECUTE ON FUNCTION public.blade_public_page(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_public_page(uuid) TO anon, authenticated, service_role;

-- Source : supabase/staged/categories-prestations/01_categories_prestations.sql
CREATE OR REPLACE FUNCTION public.blade_save_record(p_provider uuid, p_entity text, p_id uuid, p_values jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE rid uuid; cid uuid; bid uuid; v_cat uuid;
BEGIN
 IF NOT public.blade_owns_provider(p_provider) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
 rid:=COALESCE(p_id,gen_random_uuid());
 IF p_entity='service' THEN
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR NOT (p_values ? 'price') OR NOT (p_values ? 'duration_minutes') OR (p_values->>'price')::numeric<0 OR (p_values->>'price')::text IN ('NaN','Infinity','-Infinity') OR (p_values->>'duration_minutes')::int NOT BETWEEN 1 AND 1440 THEN RAISE EXCEPTION 'Invalid service'; END IF;
  v_cat:=NULLIF(p_values->>'category_id','')::uuid;
  IF v_cat IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.blade_service_categories WHERE id=v_cat AND provider_id=p_provider) THEN RAISE EXCEPTION 'Category not owned'; END IF;
  IF p_id IS NULL THEN INSERT INTO public.services(id,provider_id,name,description,price,duration_minutes,is_active,category_id) VALUES(rid,p_provider,trim(p_values->>'name'),p_values->>'description',(p_values->>'price')::numeric,(p_values->>'duration_minutes')::int,(p_values->>'is_active')::boolean,v_cat);
  ELSE UPDATE public.services SET name=trim(p_values->>'name'),description=p_values->>'description',price=(p_values->>'price')::numeric,duration_minutes=(p_values->>'duration_minutes')::int,is_active=(p_values->>'is_active')::boolean,category_id=CASE WHEN p_values ? 'category_id' THEN v_cat ELSE category_id END WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF; END IF;
 ELSIF p_entity='price' THEN
  IF (p_values->>'price')::numeric<0 OR (p_values->>'price') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid price'; END IF;
  UPDATE public.services SET price=(p_values->>'price')::numeric WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF;
 ELSIF p_entity='pricing' THEN
  IF NOT (p_values ? 'setting_value') OR (p_values->>'setting_value')::numeric<0 OR (p_values->>'setting_value') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid value'; END IF;
  IF EXISTS(SELECT 1 FROM public.pricing_settings WHERE id=rid AND setting_key='travel_interval_minutes') AND (p_values->>'setting_value')::numeric<=0 THEN RAISE EXCEPTION 'Interval must be positive'; END IF;
  UPDATE public.pricing_settings SET setting_value=(p_values->>'setting_value')::numeric WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Rule not owned'; END IF;
 ELSIF p_entity='template' THEN
  IF length(p_values->>'subject') NOT BETWEEN 1 AND 300 OR length(p_values->>'html_content')>100000 THEN RAISE EXCEPTION 'Invalid template'; END IF;
  UPDATE public.email_templates SET subject=p_values->>'subject',html_content=p_values->>'html_content' WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Template not owned'; END IF;
 ELSIF p_entity='client' THEN
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR (p_values->>'unpaid_amount')::numeric<0 THEN RAISE EXCEPTION 'Invalid client'; END IF;
  UPDATE public.clients SET name=trim(p_values->>'name'),phone=p_values->>'phone',address=p_values->>'address',is_blacklisted=(p_values->>'is_blacklisted')::boolean,unpaid_amount=(p_values->>'unpaid_amount')::numeric WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Client not owned'; END IF;
 ELSIF p_entity='work' THEN
  cid:=NULLIF(p_values->>'client_id','')::uuid; bid:=NULLIF(p_values->>'booking_id','')::uuid;
  IF cid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.clients WHERE id=cid AND provider_id=p_provider) THEN RAISE EXCEPTION 'Client not owned'; END IF;
  IF bid IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.bookings WHERE id=bid AND provider_id=p_provider AND (cid IS NULL OR client_id=cid)) THEN RAISE EXCEPTION 'Booking/client mismatch'; END IF;
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR (p_values->>'amount')::numeric<0 OR (p_values->>'amount') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid realization'; END IF;
  INSERT INTO public.prestations(id,provider_id,name,client_name,client_id,booking_id,amount,prestation_date,notes) VALUES(rid,p_provider,trim(p_values->>'name'),(SELECT name FROM public.clients WHERE id=cid),cid,bid,(p_values->>'amount')::numeric,(p_values->>'prestation_date')::date,p_values->>'notes');
 ELSE RAISE EXCEPTION 'Unknown action'; END IF;
 RETURN rid;
END; $function$;
REVOKE EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) TO authenticated;

-- Source : supabase/staged/agenda-pro/01_agenda_pro.sql
CREATE OR REPLACE FUNCTION public.blade_pro_create_booking(p_service uuid, p_date date, p_time time without time zone, p_name text, p_phone text, p_email text, p_address text DEFAULT NULL::text, p_notes text DEFAULT NULL::text)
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
REVOKE EXECUTE ON FUNCTION public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text) TO authenticated, service_role;

-- Source : supabase/migrations/20261216150000_blade_indisponibilites.sql
CREATE OR REPLACE FUNCTION public.blade_public_busy(p_provider uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  -- Même destinataire que LCS_PROVIDER_USER dans _shared/slot-requests.ts.
  lcs uuid := (SELECT id FROM public.blade_providers
    WHERE user_id = 'da0b2f45-1ee1-441e-a06d-3bd046615ca8' AND status = 'active');
  pid uuid := coalesce(p_provider, lcs);
  legacy boolean;
  lo timestamptz;
  hi timestamptz;
  busy jsonb;
  days jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to)
     OR p_to < p_from OR p_to - p_from >= 62 THEN
    RAISE EXCEPTION 'Choisis une période de 1 à 62 jours.' USING ERRCODE = '22023';
  END IF;
  -- Seul LCS a le calendrier des demandes : on n'expose pas l'emploi du temps des autres pros.
  IF pid IS NULL OR pid IS DISTINCT FROM lcs THEN
    RAISE EXCEPTION 'Prestataire indisponible' USING ERRCODE = '42501';
  END IF;
  SELECT public.has_role(p.user_id, 'superadmin') INTO legacy FROM public.blade_providers p WHERE p.id = pid;
  lo := p_from::timestamp AT TIME ZONE 'Europe/Paris';
  hi := (p_to + 1)::timestamp AT TIME ZONE 'Europe/Paris';

  -- Intervalles semi-ouverts, bornés aux jours demandés, sans distinction de provenance.
  WITH appointments AS (
    SELECT (b.appointment_date + b.appointment_time) AT TIME ZONE 'Europe/Paris' AS a,
           make_interval(mins => coalesce(nullif(s.duration_minutes, 0), 30)) AS duration
    FROM public.bookings b LEFT JOIN public.services s ON s.id = b.service_id AND s.provider_id = pid
    WHERE b.provider_id = pid AND b.status <> 'cancelled' AND b.appointment_date BETWEEN p_from - 1 AND p_to
  ), occupied AS (
    SELECT starts_at AS a, ends_at AS b FROM public.blade_provider_unavailability WHERE provider_id = pid
    UNION ALL SELECT a, a + duration FROM appointments
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('starts_at', greatest(a, lo), 'ends_at', least(b, hi))
           ORDER BY a, b), '[]'::jsonb) INTO busy FROM occupied WHERE a < hi AND b > lo;

  -- slotsForDate : les exceptions horaires remplacent toute la semaine type pour le jour.
  -- Une fermeture par mode prime ensuite. Déplier "both" pour garder un seul mode par plage.
  WITH dates AS (
    SELECT p_from + i AS d FROM generate_series(0, p_to - p_from) i
  ), weekly AS (
    SELECT day_of_week, start_time, end_time, mode FROM public.calendar_settings WHERE legacy AND is_available
    UNION ALL SELECT day_of_week, start_time, end_time, mode FROM public.blade_provider_hours
      WHERE NOT legacy AND provider_id = pid
  ), exceptions AS (
    SELECT date, start_time, end_time, mode, is_available FROM public.date_overrides
      WHERE legacy AND date BETWEEN p_from AND p_to
    UNION ALL SELECT date, start_time, end_time, mode, is_available FROM public.blade_provider_date_overrides
      WHERE NOT legacy AND provider_id = pid AND date BETWEEN p_from AND p_to
  ), timed AS (
    SELECT date AS d, start_time, end_time, mode FROM exceptions
      WHERE is_available AND start_time IS NOT NULL AND end_time IS NOT NULL
  ), openings AS (
    SELECT d, start_time, end_time, mode FROM timed
    UNION ALL SELECT x.d, w.start_time, w.end_time, w.mode FROM dates x
      JOIN weekly w ON w.day_of_week = extract(dow FROM x.d)
      WHERE NOT EXISTS (SELECT 1 FROM timed t WHERE t.d = x.d)
  ), ranges AS (
    SELECT DISTINCT o.d, o.start_time, o.end_time, m.mode FROM openings o
      JOIN (VALUES ('domicile'), ('deplacement')) m(mode) ON o.mode IN ('both', m.mode)
      WHERE NOT EXISTS (SELECT 1 FROM exceptions e WHERE e.date = o.d AND NOT e.is_available
                        AND e.start_time IS NULL AND e.mode IN ('both', m.mode))
  )
  SELECT jsonb_agg(jsonb_build_object('date', x.d, 'ranges', coalesce((
    SELECT jsonb_agg(jsonb_build_object('start', to_char(r.start_time, 'HH24:MI'),
      'end', to_char(r.end_time, 'HH24:MI'), 'mode', r.mode) ORDER BY r.start_time, r.end_time, r.mode)
    FROM ranges r WHERE r.d = x.d
  ), '[]'::jsonb)) ORDER BY x.d) INTO days FROM dates x;
  RETURN jsonb_build_object('busy', busy, 'days', days);
END $function$;
REVOKE EXECUTE ON FUNCTION public.blade_public_busy(uuid,date,date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_public_busy(uuid,date,date) TO anon, authenticated, service_role;

ALTER TABLE public.bookings DROP COLUMN blade_duration_minutes;
ALTER TABLE public.services DROP COLUMN duration_domicile_minutes;

DO $apres$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM '9108557c5cf13b09b42a24aa73dcdd97'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM '5558953c76da7da2b7cb11ba54d7a816'
     OR md5(replace(pg_get_functiondef('public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'e5c5bd58e3c17c7cb74b62026b13226b'
     OR md5(replace(pg_get_functiondef('public.blade_public_busy(uuid,date,date)'::regprocedure), chr(13), '')) IS DISTINCT FROM '531201215e99a07521fc63c4a76aef38' THEN
    RAISE EXCEPTION 'Durée sur place : définitions RPC inattendues (apres). Vérifier la base.';
  END IF;
END
$apres$;

DO $verification$
BEGIN
  IF EXISTS (SELECT * FROM duree_avant EXCEPT
SELECT oid, md5(replace(pg_get_functiondef(oid), chr(13), '')) AS empreinte,
       ARRAY(SELECT a::text FROM unnest(proacl) a ORDER BY 1) AS droits
FROM pg_proc WHERE oid IN (
  'public.blade_public_page(uuid)'::regprocedure,
  'public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure,
  'public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)'::regprocedure,
  'public.blade_public_busy(uuid,date,date)'::regprocedure
)
  ) OR EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND
    (table_name,column_name) IN (('services','duration_domicile_minutes'),('bookings','blade_duration_minutes'))) THEN
    RAISE EXCEPTION 'Fonctions, droits ou colonnes non restaurés';
  END IF;
END
$verification$;
ROLLBACK;
