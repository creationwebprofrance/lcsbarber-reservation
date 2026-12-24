-- Test autonome à exécuter en session SQL privilégiée dédiée, sur une copie de test.
-- Requiert deux prestataires actifs distincts, dont un visible. Aucun COMMIT.
-- Corps exacts de 01 et de son retour, sans leurs enveloppes transactionnelles.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $avant$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM '433ef2c40fefbdedb959740fffb3852c'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'a8e6c7115ec3cfb30632b673d9377460' THEN
    RAISE EXCEPTION 'Prix texte : définitions RPC inattendues (avant).';
  END IF;
END
$avant$;

ALTER TABLE public.services ADD COLUMN IF NOT EXISTS price_label text;
ALTER TABLE public.services ADD CONSTRAINT services_price_label_check CHECK (
  price_label IS NULL OR (char_length(trim(price_label)) BETWEEN 1 AND 60 AND price_label !~ '[[:cntrl:]]')
);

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
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'price_label', s.price_label, 'duration_minutes', s.duration_minutes, 'duration_domicile_minutes', s.duration_domicile_minutes, 'category_id', s.category_id) ORDER BY s.price)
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
  IF p_id IS NULL THEN INSERT INTO public.services(id,provider_id,name,description,price,price_label,duration_minutes,duration_domicile_minutes,is_active,category_id) VALUES(rid,p_provider,trim(p_values->>'name'),p_values->>'description',(p_values->>'price')::numeric,NULLIF(trim(p_values->>'price_label'),''),(p_values->>'duration_minutes')::int,NULLIF(p_values->>'duration_domicile_minutes','')::int,(p_values->>'is_active')::boolean,v_cat);
  ELSE UPDATE public.services SET name=trim(p_values->>'name'),description=p_values->>'description',price=(p_values->>'price')::numeric,
    price_label=CASE WHEN p_values ? 'price_label' THEN NULLIF(trim(p_values->>'price_label'),'') WHEN price IS DISTINCT FROM (p_values->>'price')::numeric THEN NULL ELSE price_label END,
    duration_minutes=(p_values->>'duration_minutes')::int,
    duration_domicile_minutes=CASE WHEN p_values ? 'duration_domicile_minutes' THEN NULLIF(p_values->>'duration_domicile_minutes','')::int ELSE duration_domicile_minutes END,
    is_active=(p_values->>'is_active')::boolean,category_id=CASE WHEN p_values ? 'category_id' THEN v_cat ELSE category_id END WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF; END IF;
 ELSIF p_entity='price' THEN
  IF (p_values->>'price')::numeric<0 OR (p_values->>'price') IN ('NaN','Infinity','-Infinity') THEN RAISE EXCEPTION 'Invalid price'; END IF;
  UPDATE public.services SET price=(p_values->>'price')::numeric,
    price_label=CASE WHEN p_values ? 'price_label' THEN NULLIF(trim(p_values->>'price_label'),'') WHEN price IS DISTINCT FROM (p_values->>'price')::numeric THEN NULL ELSE price_label END WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF;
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
REVOKE EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) TO authenticated, service_role;

DO $apres$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'df1ce0bb444d83223ebfbe1af15b3973'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM '92324696908333f2d1b9b71774c93156' THEN
    RAISE EXCEPTION 'Prix texte : définitions RPC inattendues (apres).';
  END IF;
END
$apres$;

DO $test$
DECLARE
  a record;
  b record;
  sid uuid;
  bad text;
  got jsonb;
  vals jsonb := '{"name":"Test tarif BLADE","duration_minutes":45,"price":20,"is_active":true}';
BEGIN
  SELECT id, user_id INTO STRICT a FROM public.blade_providers
    WHERE status='active' AND opt_searchable ORDER BY id LIMIT 1;
  SELECT id, user_id INTO STRICT b FROM public.blade_providers
    WHERE status='active' AND user_id <> a.user_id ORDER BY id LIMIT 1;
  IF has_function_privilege('anon','public.blade_save_record(uuid,text,uuid,jsonb)','EXECUTE')
    OR NOT has_function_privilege('anon','public.blade_public_page(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Droits RPC inattendus';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',a.user_id,'role','authenticated')::text, true);
  sid := public.blade_save_record(a.id,'service',NULL,vals || '{"price_label":" Dès 20 € "}'::jsonb);
  PERFORM public.blade_save_record(a.id,'service',sid,vals);
  PERFORM public.blade_save_record(a.id,'price',sid,vals);
  IF NOT (public.blade_provider_bundle()->'services' @> jsonb_build_array(
    jsonb_build_object('id',sid,'price_label','Dès 20 €'))) IS TRUE THEN
    RAISE EXCEPTION 'Valeur absente du compte A après mise à jour sans la clé';
  END IF;

  PERFORM set_config('request.jwt.claims','{}',true);
  SELECT s INTO got FROM jsonb_array_elements(public.blade_public_page(a.id)->'services') AS x(s)
    WHERE s->>'id'=sid::text;
  IF got->>'price_label' IS DISTINCT FROM 'Dès 20 €' THEN RAISE EXCEPTION 'Tarif public incorrect'; END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',b.user_id,'role','authenticated')::text, true);
  BEGIN
    PERFORM public.blade_save_record(b.id,'service',sid,vals || '{"price_label":"Autre"}'::jsonb);
    RAISE EXCEPTION 'B a pu modifier la prestation de A';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Service not owned' THEN RAISE; END IF;
  END;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',a.user_id,'role','authenticated')::text, true);
  FOREACH bad IN ARRAY ARRAY[' ', repeat('x',61), 'a'||chr(10)||'b'] LOOP
    BEGIN
      UPDATE public.services SET price_label=bad WHERE id=sid;
      RAISE EXCEPTION 'Libellé invalide accepté';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  PERFORM public.blade_save_record(a.id,'price',sid,'{"price":21}');
  IF EXISTS (SELECT FROM public.services WHERE id=sid AND price_label IS NOT NULL) THEN RAISE EXCEPTION 'Ancien tarif conservé'; END IF;
  PERFORM public.blade_save_record(a.id,'price',sid,'{"price":0,"price_label":" Sur devis "}');
  IF NOT EXISTS (SELECT FROM public.services WHERE id=sid AND price=0 AND price_label='Sur devis') THEN RAISE EXCEPTION 'Devis incorrect'; END IF;
  PERFORM public.blade_save_record(a.id,'service',sid,vals);
  IF EXISTS (SELECT FROM public.services WHERE id=sid AND price_label IS NOT NULL) THEN RAISE EXCEPTION 'Devis conservé'; END IF;
  PERFORM public.blade_save_record(a.id,'service',sid,vals || '{"price_label":"Dès 20"}'::jsonb);
  PERFORM public.blade_save_record(a.id,'price',sid,'{"price":20,"price_label":null}');
  IF EXISTS (SELECT FROM public.services WHERE id=sid AND price_label IS NOT NULL) THEN RAISE EXCEPTION 'Effacement incorrect'; END IF;
END
$test$;

DO $avant$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'df1ce0bb444d83223ebfbe1af15b3973'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM '92324696908333f2d1b9b71774c93156' THEN
    RAISE EXCEPTION 'Prix texte : définitions RPC inattendues (avant).';
  END IF;
END
$avant$;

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
REVOKE EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_save_record(uuid,text,uuid,jsonb) TO authenticated, service_role;

ALTER TABLE public.services DROP COLUMN price_label;

DO $apres$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure), chr(13), '')) IS DISTINCT FROM '433ef2c40fefbdedb959740fffb3852c'
     OR md5(replace(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure), chr(13), '')) IS DISTINCT FROM 'a8e6c7115ec3cfb30632b673d9377460' THEN
    RAISE EXCEPTION 'Prix texte : définitions RPC inattendues (apres).';
  END IF;
END
$apres$;

ROLLBACK;
