-- À insérer après la migration sans COMMIT, avant ROLLBACK. Aucun envoi réel.
DO $test$
DECLARE
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid();
  a uuid := gen_random_uuid(); b uuid := gen_random_uuid();
  sa uuid := gen_random_uuid(); sb uuid := gen_random_uuid();
  rdv uuid := gen_random_uuid(); annule uuid := gen_random_uuid();
  mail text := rdv::text || '@example.test';
  jour date := (now() AT TIME ZONE 'Europe/Paris')::date + 10;
  bloc uuid; passe uuid := gen_random_uuid(); modif uuid; ancienne uuid; reponse jsonb;
  f record; qui text;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.blade_pro_update_booking(uuid,uuid,date,time,integer,numeric,text,text,text)', 'authenticated'),
    ('public.blade_update_unavailability(uuid,date,time,time,text)', 'authenticated'),
    ('public.blade_claim_booking_change(uuid,uuid)', 'service_role')
  ) AS droits(signature, beneficiaire) LOOP
    FOREACH qui IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(qui, f.signature, 'EXECUTE') IS DISTINCT FROM (qui = f.beneficiaire) THEN
        RAISE EXCEPTION 'Droits incorrects pour % sur %', qui, f.signature;
      END IF;
    END LOOP;
    IF EXISTS (SELECT FROM pg_proc p, LATERAL aclexplode(p.proacl) x
      WHERE p.oid = f.signature::regprocedure AND x.privilege_type = 'EXECUTE'
        AND x.grantee NOT IN (p.proowner, f.beneficiaire::regrole)) THEN
      RAISE EXCEPTION 'Droit supplémentaire sur %', f.signature;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = 'public.blade_booking_changes'::regclass AND relrowsecurity)
    OR EXISTS (SELECT FROM pg_policy WHERE polrelid = 'public.blade_booking_changes'::regclass)
    OR EXISTS (SELECT FROM pg_class c, LATERAL aclexplode(c.relacl) x
      WHERE c.oid = 'public.blade_booking_changes'::regclass AND x.grantee <> c.relowner) THEN
    RAISE EXCEPTION 'Journal insuffisamment protégé';
  END IF;

  INSERT INTO auth.users(id,email,raw_user_meta_data,raw_app_meta_data,aud,role,created_at,updated_at)
    SELECT u,u::text || '@example.test','{}','{}','authenticated','authenticated',now(),now()
    FROM unnest(ARRAY[ua,ub]) AS ids(u);
  INSERT INTO public.blade_providers(id,user_id,display_name,email,status) VALUES
    (a,ua,'Salon A',ua::text || '@example.test','active'),
    (b,ub,'Salon B',ub::text || '@example.test','active');
  INSERT INTO public.services(id,provider_id,name,price,duration_minutes,is_active) VALUES
    (sa,a,'Coupe A',30,45,true), (sb,b,'Coupe B',40,60,true);
  INSERT INTO public.bookings(id,provider_id,service_id,client_name,client_email,client_phone,
    appointment_date,appointment_time,status,total_price,blade_duration_minutes,deposit_paid,travel_fee,notes)
  VALUES
    (rdv,a,sa,'Client A',mail,'0000000000',jour,'10:00','confirmed',30,45,true,5,'Note privée'),
    (gen_random_uuid(),a,sa,'Client B',gen_random_uuid()::text || '@example.test','0000000000',
      jour,'11:00','pending',30,45,false,0,NULL),
    (annule,a,sa,'Client C',gen_random_uuid()::text || '@example.test','0000000000',
      jour,'12:00','cancelled',30,45,false,0,NULL);
  UPDATE public.bookings SET blade_reminder_sent_at = now(), reminder_day_sent_at = now(),
    reminder_2h_sent_at = now() WHERE id = rdv;
  INSERT INTO public.blade_trips(booking_id,provider_id,token,status,started_at,duration_s,distance_m,route,dest)
    VALUES (rdv,a,replace(gen_random_uuid()::text,'-',''),'en_route',now(),300,1500,'[]','{}');

  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);
  PERFORM set_config('role','authenticated',true);
  bloc := public.blade_add_unavailability(jour,'15:00','17:00','Pause');
  PERFORM set_config('request.jwt.claims',json_build_object('sub',ub,'role','authenticated')::text,true);
  BEGIN
    PERFORM public.blade_update_unavailability(bloc,jour,NULL,NULL,NULL);
    RAISE EXCEPTION 'Indisponibilité tierce modifiable';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Indisponibilité introuvable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.blade_pro_update_booking(rdv,sb,jour,'13:00',60,40,'Client B','0000000000',NULL);
    RAISE EXCEPTION 'Rendez-vous tiers modifiable';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Rendez-vous introuvable' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);
  -- À 200 plages futures, déplacer une plage reste possible, en réactiver une non.
  PERFORM set_config('role','postgres',true);
  INSERT INTO public.blade_provider_unavailability(provider_id,starts_at,ends_at)
    SELECT a,now()+i*interval '1 day',now()+i*interval '1 day'+interval '1 hour'
    FROM generate_series(20,218) AS jours(i);
  INSERT INTO public.blade_provider_unavailability(id,provider_id,starts_at,ends_at)
    VALUES (passe,a,(jour-12 + time '12:00') AT TIME ZONE 'Europe/Paris',
      (jour-12 + time '13:00') AT TIME ZONE 'Europe/Paris');
  PERFORM set_config('role','authenticated',true);
  PERFORM public.blade_update_unavailability(bloc,jour+1,'16:00','00:00',' Soirée ');
  BEGIN
    PERFORM public.blade_update_unavailability(passe,jour,NULL,NULL,NULL);
    RAISE EXCEPTION 'Plafond des indisponibilités ignoré';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Tu as déjà 200 indisponibilités à venir : supprime-en une avant d''en ajouter.' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.blade_pro_update_booking(rdv,sb,jour,'10:00',45,30,'Client A','0000000000',NULL);
    RAISE EXCEPTION 'Prestation tierce acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Prestation introuvable' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.blade_pro_update_booking(rdv,sa,jour,'11:00',45,30,'Client A','0000000000',NULL);
    RAISE EXCEPTION 'Créneau occupé accepté';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Ce créneau est déjà pris' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.blade_pro_update_booking(rdv,sa,jour-11,'10:00',45,30,'Client A','0000000000',NULL);
    RAISE EXCEPTION 'Date passée acceptée';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Choisis une date dans les 12 prochains mois' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.blade_pro_update_booking(annule,sa,jour,'13:00',45,30,'Client C','0000000000',NULL);
    RAISE EXCEPTION 'Rendez-vous annulé modifiable';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Ce rendez-vous ne peut plus être modifié' THEN RAISE; END IF;
  END;
  reponse := public.blade_pro_update_booking(rdv,sa,jour,'10:00',45,30,'Client A','0000000000',NULL);
  IF reponse IS DISTINCT FROM '{"change_id":null,"notify":false}'::jsonb THEN
    RAISE EXCEPTION 'Modification fictive';
  END IF;
  reponse := public.blade_pro_update_booking(rdv,sa,jour+1,'10:30',60,35,'Client A','0000000000','Rue A');
  modif := (reponse->>'change_id')::uuid;
  IF modif IS NULL OR reponse->'notify' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'Déplacement sans notification';
  END IF;

  PERFORM set_config('role','postgres',true);
  IF NOT EXISTS (SELECT FROM public.blade_provider_unavailability WHERE id = bloc AND provider_id = a
    AND starts_at AT TIME ZONE 'Europe/Paris' = (jour+1) + time '16:00'
    AND ends_at AT TIME ZONE 'Europe/Paris' = (jour+2)::timestamp AND note = 'Soirée') THEN
    RAISE EXCEPTION 'Indisponibilité mal enregistrée';
  END IF;
  IF NOT EXISTS (SELECT FROM public.bookings WHERE id = rdv AND provider_id = a AND service_id = sa
    AND appointment_date = jour+1 AND appointment_time = '10:30' AND blade_duration_minutes = 60
    AND total_price = 35 AND client_address = 'Rue A' AND client_email = mail AND status = 'confirmed'
    AND deposit_paid AND travel_fee = 5 AND notes = 'Note privée' AND blade_reminder_sent_at IS NULL
    AND reminder_day_sent_at IS NULL AND reminder_2h_sent_at IS NULL)
    OR EXISTS (SELECT FROM public.blade_trips WHERE booking_id = rdv) THEN
    RAISE EXCEPTION 'Déplacement incomplet ou champs protégés altérés';
  END IF;
  IF (SELECT count(*) FROM public.blade_booking_changes WHERE booking_id = rdv) <> 1
    OR NOT EXISTS (SELECT FROM public.blade_booking_changes WHERE id = modif AND booking_id = rdv
      AND provider_id = a AND changed_by = ua AND old_date = jour AND old_time = '10:00'
      AND old_duration = 45 AND old_price = 30 AND old_service_id = sa AND notified_at IS NULL) THEN
    RAISE EXCEPTION 'Historique incorrect';
  END IF;

  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('role','service_role',true);
  IF public.blade_claim_booking_change(modif,ub) IS NOT NULL THEN RAISE EXCEPTION 'Mauvais expéditeur accepté'; END IF;
  reponse := public.blade_claim_booking_change(modif,ua);
  IF (reponse->>'booking_id')::uuid IS DISTINCT FROM rdv OR (reponse->>'old_date')::date IS DISTINCT FROM jour
    OR (reponse->>'old_time')::time IS DISTINCT FROM time '10:00' THEN
    RAISE EXCEPTION 'Ancien créneau manquant';
  END IF;
  IF public.blade_claim_booking_change(modif,ua) IS NOT NULL THEN RAISE EXCEPTION 'Double envoi possible'; END IF;

  PERFORM set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);
  PERFORM set_config('role','authenticated',true);
  reponse := public.blade_pro_update_booking(rdv,sa,jour+1,'10:30',60,36,'Client A','0000000000','Rue A');
  ancienne := (reponse->>'change_id')::uuid;
  reponse := public.blade_pro_update_booking(rdv,sa,jour+1,'10:30',60,36,'Client A2','0000000000','Rue A');
  modif := (reponse->>'change_id')::uuid;
  IF ancienne IS NULL OR modif IS NULL OR reponse->'notify' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'Notification indue pour un changement de nom';
  END IF;
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('role','service_role',true);
  IF public.blade_claim_booking_change(ancienne,ua) IS NOT NULL
    OR public.blade_claim_booking_change(modif,ua) IS NOT NULL THEN
    RAISE EXCEPTION 'Envoi possible pour une modification obsolète ou privée';
  END IF;

  PERFORM set_config('request.jwt.claims',json_build_object('sub',ua,'role','authenticated')::text,true);
  PERFORM set_config('role','authenticated',true);
  FOR i IN 4..10 LOOP
    PERFORM public.blade_pro_update_booking(rdv,sa,jour+1,'10:30',60,40+i,'Client A2','0000000000','Rue A');
  END LOOP;
  BEGIN
    PERFORM public.blade_pro_update_booking(rdv,sa,jour+1,'10:30',60,51,'Client A2','0000000000','Rue A');
    RAISE EXCEPTION 'Plafond de modifications ignoré';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Trop de modifications en 24 h (10 au maximum)' THEN RAISE; END IF;
  END;
  PERFORM set_config('role','postgres',true);
  IF (SELECT count(*) FROM public.blade_booking_changes WHERE booking_id = rdv) <> 10
    OR (SELECT count(*) FROM public.blade_booking_changes WHERE booking_id = rdv AND notified_at IS NOT NULL) <> 1 THEN
    RAISE EXCEPTION 'Nombre incorrect de modifications ou de réservations d’envoi';
  END IF;
END $test$;
