-- Après la migration sans COMMIT, avant ROLLBACK. Aucun envoi réel.
DO $$
DECLARE adm uuid; a uuid; b uuid; ua uuid; ub uuid; news uuid; other uuid; f record; who text;
BEGIN
  SELECT user_id INTO adm FROM public.user_roles WHERE role = 'superadmin' LIMIT 1;
  SELECT id, user_id INTO a, ua FROM public.blade_providers p
    WHERE status = 'active' AND user_id IS NOT NULL AND nullif(trim(email), '') IS NOT NULL
      AND NOT public.blade_profile_opted_out(p.id)
      AND NOT EXISTS (SELECT FROM public.user_roles WHERE user_id = p.user_id AND role = 'superadmin') LIMIT 1;
  SELECT id, user_id INTO b, ub FROM public.blade_providers p
    WHERE status = 'active' AND user_id <> ua
      AND NOT EXISTS (SELECT FROM public.user_roles WHERE user_id = p.user_id AND role = 'superadmin') LIMIT 1;
  IF adm IS NULL OR a IS NULL OR b IS NULL THEN
    RAISE EXCEPTION 'Il faut un superadmin et deux prestataires actifs non superadmins distincts, dont un avec e-mail sans opposition';
  END IF;
  FOR f IN SELECT * FROM (VALUES
    ('public.blade_admin_create_announcement(text, text, uuid[], boolean)', 'authenticated'),
    ('public.blade_admin_announcements()', 'authenticated'),
    ('public.blade_admin_announcement_targets()', 'authenticated'),
    ('public.blade_my_announcements()', 'authenticated'),
    ('public.blade_read_announcement(uuid)', 'authenticated'),
    ('public.blade_reserve_announcement_email(uuid, uuid, uuid)', 'service_role'),
    ('public.blade_finish_announcement_email(uuid, uuid, boolean)', 'service_role')
  ) AS rights(sig, grantee) LOOP
    FOREACH who IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(who, f.sig, 'EXECUTE') IS DISTINCT FROM (who = f.grantee) THEN
        RAISE EXCEPTION 'Droits incorrects pour % sur %', who, f.sig;
      END IF;
    END LOOP;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  BEGIN
    PERFORM public.blade_admin_create_announcement('Test', 'Message de test', ARRAY[a], true);
    RAISE EXCEPTION 'Création autorisée';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.blade_admin_announcements();
    RAISE EXCEPTION 'Historique accessible';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  BEGIN
    PERFORM public.blade_admin_announcement_targets();
    RAISE EXCEPTION 'Liste accessible';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('role','postgres',true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  news := public.blade_admin_create_announcement('Test', 'Message de test', ARRAY[a,a], true);
  BEGIN
    PERFORM public.blade_admin_create_announcement(' Test ', 'Message de test', ARRAY[b], true);
    RAISE EXCEPTION 'Doublon accepté';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Annonce déjà créée' THEN RAISE; END IF;
  END;
  IF jsonb_array_length(public.blade_admin_announcements()->0->'recipients') IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Destinataires incorrects';
  END IF;
  PERFORM set_config('role','postgres',true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  IF public.blade_my_announcements() @> jsonb_build_array(jsonb_build_object('id', news)) THEN RAISE EXCEPTION 'Annonce visible par B'; END IF;
  PERFORM public.blade_read_announcement(news);
  PERFORM set_config('role','postgres',true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  IF NOT public.blade_my_announcements() @> jsonb_build_array(jsonb_build_object('id', news)) THEN RAISE EXCEPTION 'Annonce absente pour A'; END IF;
  PERFORM public.blade_read_announcement(news);
  IF public.blade_my_announcements() @> jsonb_build_array(jsonb_build_object('id', news)) THEN RAISE EXCEPTION 'Lecture ignorée'; END IF;
  PERFORM set_config('role','postgres',true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
  other := public.blade_admin_create_announcement('Opposition', 'Second message', ARRAY[a,b], true);
  PERFORM set_config('role','postgres',true);
  INSERT INTO public.blade_profile_optouts(provider_id) VALUES (b) ON CONFLICT DO NOTHING;
  PERFORM set_config('role','service_role',true);
  BEGIN
    PERFORM public.blade_reserve_announcement_email(news,a,ub);
    RAISE EXCEPTION 'Expéditeur invalide accepté';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  IF public.blade_reserve_announcement_email(news,a,adm)->>'email' IS NULL THEN RAISE EXCEPTION 'Réservation'; END IF;
  IF public.blade_reserve_announcement_email(news,a,adm)->>'reason' IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Attente'; END IF;
  IF public.blade_finish_announcement_email(news,a,true) IS NOT TRUE THEN RAISE EXCEPTION 'Confirmation'; END IF;
  IF public.blade_reserve_announcement_email(news,a,adm)->>'reason' IS DISTINCT FROM 'sent' THEN RAISE EXCEPTION 'Double envoi'; END IF;
  IF public.blade_reserve_announcement_email(other,b,adm)->>'reason' IS DISTINCT FROM 'opted_out' THEN RAISE EXCEPTION 'Opposition ignorée'; END IF;
  IF public.blade_reserve_announcement_email(other,a,adm)->>'email' IS NULL THEN RAISE EXCEPTION 'Seconde annonce'; END IF;
  IF public.blade_finish_announcement_email(other,a,false) IS NOT TRUE THEN RAISE EXCEPTION 'Échec non enregistré'; END IF;
  IF public.blade_reserve_announcement_email(other,a,adm)->>'attempt' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'Reprise bloquée'; END IF;
  PERFORM set_config('role','postgres',true);
  UPDATE public.blade_announcement_recipients SET reserved_at = clock_timestamp() - interval '3 days' WHERE announcement_id = other AND provider_id = a;
  IF public.blade_reserve_announcement_email(other,a,adm)->>'reason' IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Résultat incertain renvoyé'; END IF;
  UPDATE public.blade_announcement_recipients SET email_requested = false, reserved_at = NULL WHERE announcement_id = other AND provider_id = a;
  IF public.blade_reserve_announcement_email(other,a,adm)->>'reason' IS DISTINCT FROM 'ineligible' THEN RAISE EXCEPTION 'E-mail non demandé envoyé'; END IF;
  PERFORM set_config('role','service_role',true);
  PERFORM set_config('role','postgres',true);
END $$;
