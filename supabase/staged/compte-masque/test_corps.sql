-- À exécuter entre la migration sans COMMIT et un ROLLBACK. Wild coiffure (test, masqué) et JJ Hairstyles (visible).
DO $t$
DECLARE w uuid := '37610885-4fe9-405c-b40d-9069456d7d0c'; j uuid := 'b57663c0-4bcc-4593-8853-8339803dd28d'; u uuid; n int; logo text; jlogo text; attendu int;
BEGIN
  SELECT count(*) INTO attendu FROM blade_provider_pages WHERE provider_id = w AND salon_address_visible;
  SELECT user_id INTO u FROM blade_providers WHERE id = w;
  SELECT coalesce(logo_path, cover_path, gallery_paths[1]) INTO logo FROM blade_provider_pages WHERE provider_id = w;
  SELECT coalesce(logo_path, cover_path, gallery_paths[1]) INTO jlogo FROM blade_provider_pages WHERE provider_id = j;
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true); PERFORM set_config('role', 'anon', true);
  SELECT count(*) INTO n FROM blade_provider_pages WHERE provider_id = w; IF n <> 0 THEN RAISE EXCEPTION 'page masquée lisible'; END IF;
  IF logo IS NOT NULL AND blade_media_published(logo) THEN RAISE EXCEPTION 'média masqué lisible'; END IF;
  IF jlogo IS NULL OR NOT blade_media_published(jlogo) THEN RAISE EXCEPTION 'média public fermé'; END IF;
  IF blade_public_page(j) IS NULL THEN RAISE EXCEPTION 'page publique fermée'; END IF;
  PERFORM set_config('role', 'authenticated', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO n FROM blade_provider_pages WHERE provider_id = w;
  IF attendu <> 1 OR n <> attendu THEN RAISE EXCEPTION 'propriétaire'; END IF;
  IF blade_public_page(w) IS NULL THEN RAISE EXCEPTION 'le propriétaire ne lit plus sa page'; END IF;
  PERFORM set_config('role', 'postgres', true);
END $t$;
