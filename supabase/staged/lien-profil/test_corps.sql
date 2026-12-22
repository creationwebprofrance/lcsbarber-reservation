-- Entre la migration et le rollback, le tout annulé.
CREATE TEMP TABLE t_res(r jsonb) ON COMMIT DROP;
DO $t$
DECLARE a uuid := (SELECT id FROM public.blade_providers WHERE display_name = 'TEST BLADE'); l uuid := public.blade_lcs_provider_id(); j jsonb;
BEGIN
  INSERT INTO t_res SELECT jsonb_object_agg(p.display_name, s.slug) FROM public.blade_provider_slugs s JOIN public.blade_providers p ON p.id = s.provider_id;
  IF (public.blade_profile_link('lcs-barber')->>'provider_id')::uuid IS DISTINCT FROM l THEN RAISE EXCEPTION 'nom court'; END IF;
  IF public.blade_profile_link(l::text)->>'slug' <> 'lcs-barber' THEN RAISE EXCEPTION 'identifiant'; END IF;
  IF public.blade_profile_link('inconnu') IS NOT NULL OR public.blade_profile_link(NULL) IS NOT NULL THEN RAISE EXCEPTION 'inconnu'; END IF;
  -- copier le nom d'un autre ne prend pas son lien ; l'ancien lien reste valable
  UPDATE public.blade_providers SET display_name = 'LCS Barber' WHERE id = a;
  IF public.blade_profile_link(a::text)->>'slug' <> 'lcs-barber-2' THEN RAISE EXCEPTION 'doublon %', public.blade_profile_link(a::text); END IF;
  IF (public.blade_profile_link('lcs-barber')->>'provider_id')::uuid <> l THEN RAISE EXCEPTION 'lien volé'; END IF;
  IF (public.blade_profile_link('test-blade')->>'provider_id')::uuid <> a THEN RAISE EXCEPTION 'ancien lien perdu'; END IF;
  UPDATE public.blade_providers SET display_name = 'TEST BLADE' WHERE id = a;
  IF public.blade_profile_link(a::text)->>'slug' <> 'test-blade' THEN RAISE EXCEPTION 'retour au nom'; END IF;
  FOR i IN 1..12 LOOP UPDATE public.blade_providers SET display_name = 'Nom ' || i WHERE id = a; END LOOP;
  IF (SELECT count(*) FROM public.blade_provider_slugs WHERE provider_id = a) <> 10 THEN RAISE EXCEPTION 'plafond'; END IF;
  UPDATE public.blade_providers SET display_name = '🌸🌸' WHERE id = a;
  IF public.blade_profile_link(a::text)->>'slug' <> 'pro' THEN RAISE EXCEPTION 'emoji'; END IF;
  UPDATE public.blade_providers SET opt_searchable = false WHERE id = a;
  IF public.blade_profile_link('pro') IS NOT NULL THEN RAISE EXCEPTION 'profil masqué visible'; END IF;
  IF has_table_privilege('anon', 'public.blade_provider_slugs', 'select') OR has_function_privilege('authenticated', 'public.blade_assign_slug(uuid,text)', 'execute')
    OR NOT has_function_privilege('anon', 'public.blade_profile_link(text)', 'execute') THEN RAISE EXCEPTION 'droits'; END IF;
  INSERT INTO t_res VALUES ('"tests OK"');
END $t$;
