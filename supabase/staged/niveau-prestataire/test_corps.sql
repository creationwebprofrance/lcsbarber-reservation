-- À exécuter entre la migration sans COMMIT et un ROLLBACK.
DO $t$
DECLARE adm uuid; adm_p uuid; a uuid; ua uuid; b uuid; refus int := 0;
BEGIN
  SELECT r.user_id INTO adm FROM public.user_roles r WHERE r.role = 'superadmin' LIMIT 1;
  SELECT id, user_id INTO a, ua FROM public.blade_providers WHERE status = 'active' AND opt_searchable AND user_id IS NOT NULL AND user_id <> adm ORDER BY id LIMIT 1;
  SELECT id INTO b FROM public.blade_providers WHERE id <> a ORDER BY id LIMIT 1;
  IF adm IS NULL OR ua IS NULL OR b IS NULL THEN RAISE EXCEPTION 'comptes de test manquants'; END IF;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  PERFORM public.blade_set_level('intermediaire');
  IF public.blade_my_level() IS DISTINCT FROM 'intermediaire' THEN RAISE EXCEPTION 'lecture'; END IF;
  IF (SELECT count(*) FROM public.blade_providers WHERE level IS NOT NULL) <> 1 THEN RAISE EXCEPTION 'autre ligne touchée'; END IF;
  BEGIN PERFORM public.blade_set_level('confirme', b); EXCEPTION WHEN insufficient_privilege THEN refus := refus + 1; END;
  BEGIN PERFORM public.blade_set_level('expert'); EXCEPTION WHEN invalid_parameter_value THEN refus := refus + 1; END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', adm, 'role', 'authenticated')::text, true);
  PERFORM public.blade_set_level('confirme', a);
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  IF public.blade_provider_levels()->>a::text IS DISTINCT FROM 'confirme' THEN RAISE EXCEPTION 'public'; END IF;
  UPDATE public.blade_providers SET status = 'pending' WHERE id = a;
  IF public.blade_provider_levels() ? a::text THEN RAISE EXCEPTION 'compte en attente visible'; END IF;
  UPDATE public.blade_providers SET status = 'active', opt_searchable = false WHERE id = a;
  IF public.blade_provider_levels() ? a::text THEN RAISE EXCEPTION 'compte masqué visible'; END IF;
  BEGIN PERFORM public.blade_set_level('confirme'); EXCEPTION WHEN insufficient_privilege THEN refus := refus + 1; END;
  IF refus <> 3 THEN RAISE EXCEPTION 'refus attendus : 3, obtenus %', refus; END IF;
  IF has_function_privilege('anon', 'public.blade_set_level(text,uuid)', 'EXECUTE') OR has_function_privilege('anon', 'public.blade_my_level()', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.blade_provider_levels()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.blade_set_level(text,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.blade_set_level(text,uuid)', 'EXECUTE') THEN RAISE EXCEPTION 'droits'; END IF;
END $t$;
