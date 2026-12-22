-- À exécuter entre la migration sans COMMIT et un ROLLBACK.
DO $t$
DECLARE a uuid; adm uuid; r jsonb; n int;
BEGIN
  SELECT user_id INTO adm FROM public.user_roles WHERE role='superadmin' LIMIT 1;
  SELECT t.provider_id INTO a FROM public.blade_profile_reminder_targets(NULL) t JOIN public.blade_providers p ON p.id=t.provider_id
    WHERE NOT t.opted_out AND nullif(trim(p.email),'') IS NOT NULL LIMIT 1;
  IF a IS NULL OR adm IS NULL THEN RAISE EXCEPTION 'pas de profil de test'; END IF;
  DELETE FROM public.blade_profile_reminders WHERE provider_id=a;
  FOR n IN 1..3 LOOP
    r := public.blade_reserve_profile_reminder(a,adm);
    IF r->>'id' IS NULL THEN RAISE EXCEPTION 'relance % refusée %', n, r->>'reason'; END IF;
    IF public.blade_reserve_profile_reminder(a,adm)->>'reason' IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'pending'; END IF;
    PERFORM public.blade_finish_profile_reminder((r->>'id')::uuid, true);
    IF public.blade_reserve_profile_reminder(a,adm)->>'reason' IS DISTINCT FROM 'cooldown' THEN RAISE EXCEPTION 'double clic'; END IF;
    UPDATE public.blade_profile_reminders SET sent_at=sent_at-interval '6 minutes', reserved_at=reserved_at-interval '6 minutes' WHERE provider_id=a;
  END LOOP;
  PERFORM set_config('request.jwt.claims', json_build_object('sub',adm,'role','authenticated')::text, true);
  SELECT (e->>'reminder_count')::int INTO n FROM jsonb_array_elements(public.blade_incomplete_profiles()) e WHERE e->>'provider_id'=a::text;
  IF n IS DISTINCT FROM 3 THEN RAISE EXCEPTION 'compteur %', n; END IF;
  INSERT INTO public.blade_profile_optouts(provider_id) VALUES (a);
  IF public.blade_reserve_profile_reminder(a,adm)->>'reason' IS DISTINCT FROM 'opted_out' THEN RAISE EXCEPTION 'désinscription'; END IF;
  IF has_function_privilege('authenticated','public.blade_reserve_profile_reminder(uuid,uuid)','EXECUTE')
    OR has_function_privilege('anon','public.blade_incomplete_profiles()','EXECUTE') THEN RAISE EXCEPTION 'droits'; END IF;
END $t$;
