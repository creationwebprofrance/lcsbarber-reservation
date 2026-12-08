-- Retour arrière de 01_categories_prestations.sql.
-- NON APPLIQUÉ. À lancer seulement avec l'accord de l'utilisateur, APRÈS avoir retiré du site tout
-- appel à blade_save_service_category, blade_delete_service_category, blade_reorder_service_categories
-- (sinon ces appels échouent) ; le front peut garder la lecture des clés 'categories' / 'category_id',
-- qui disparaissent simplement.
--
-- Ce que fait le fichier :
--   1. Remet blade_save_record(uuid,text,uuid,jsonb), blade_provider_bundle() et blade_public_page(uuid)
--      EXACTEMENT telles qu'avant (pg_get_functiondef du 2026-12-09, md5 9110704beec1ee4da5bf621a81aa7737,
--      b0dbc9f86dd4794929f5bc8e79ac4912, fe2bf4ed7860751ecd786048b5c75428, vérifiés dans la transaction).
--      CREATE OR REPLACE conserve propriétaire et droits.
--   2. Supprime les 3 RPC de catégories (aucune donnée).
--   3. NE SUPPRIME PAS la colonne : services.category_id est RENOMMÉE category_id_retire (index et FK
--      renommés aussi) ; les rattachements restent récupérables mais ne sont plus lus ni écrits par les
--      fonctions restaurées. Seul effet visible : blade_provider_bundle (to_jsonb des services) renvoie
--      au propriétaire une clé category_id_retire. Un DROP COLUMN définitif reste une décision séparée.
--   4. NE SUPPRIME PAS la table : public.blade_service_categories est RENOMMÉE
--      blade_service_categories_rollback_AAAAMMJJ (date du jour à Paris) ; sa clé, son index unique et
--      ses contraintes reçoivent le suffixe _rb_AAAAMMJJ. RLS activée, aucun droit pour anon ni
--      authenticated. La migration refuse ensuite de repartir tant que cette table et la colonne
--      category_id_retire existent. Un DROP TABLE définitif reste une décision séparée de l'utilisateur.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'table absente : public.blade_service_categories' WHERE to_regclass('public.blade_service_categories') IS NULL
--   UNION ALL SELECT 'colonne absente : services.category_id' WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns
--     WHERE table_schema = 'public' AND table_name = 'services' AND column_name = 'category_id')
--   UNION ALL SELECT 'colonne services.category_id_retire existe deja' WHERE EXISTS (SELECT 1 FROM information_schema.columns
--     WHERE table_schema = 'public' AND table_name = 'services' AND column_name = 'category_id_retire')
--   UNION ALL SELECT 'table de retour arriere du jour existe deja'
--     WHERE to_regclass('public.blade_service_categories_rollback_' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD')) IS NOT NULL
--   UNION ALL SELECT 'fonction modifiee depuis la migration : ' || p.proname FROM pg_proc p
--     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('blade_save_record', 'blade_provider_bundle', 'blade_public_page')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('5558953c76da7da2b7cb11ba54d7a816', '87c6f62c5c601185e6786f25938a1636', '24b6f93dce57534dd7065c85f383bf4c');
-- La même garde est rejouée en tête de la transaction.
--
-- Commande : env -u SUPABASE_ACCESS_TOKEN node scripts/supabase-sql.mjs supabase/staged/categories-prestations/01_categories_prestations.rollback.sql

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regclass('public.blade_service_categories') IS NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : public.blade_service_categories absente (migration non appliquée ou déjà annulée)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'services' AND column_name = 'category_id')
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'services' AND column_name = 'category_id_retire') THEN
    RAISE EXCEPTION 'Retour arrière annulé : services.category_id absente ou category_id_retire déjà présente';
  END IF;
  IF to_regclass('public.blade_service_categories_rollback_' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD')) IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière annulé : une table blade_service_categories_rollback du jour existe déjà';
  END IF;
  IF (SELECT md5(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure))) IS DISTINCT FROM '5558953c76da7da2b7cb11ba54d7a816'
     OR (SELECT md5(pg_get_functiondef('public.blade_provider_bundle()'::regprocedure))) IS DISTINCT FROM '87c6f62c5c601185e6786f25938a1636'
     OR (SELECT md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure))) IS DISTINCT FROM '24b6f93dce57534dd7065c85f383bf4c' THEN
    RAISE EXCEPTION 'Retour arrière annulé : blade_save_record, blade_provider_bundle ou blade_public_page a changé depuis la migration';
  END IF;
END $g$;

-- 1. Définitions d'origine (pg_get_functiondef du 2026-12-09, telles quelles).
CREATE OR REPLACE FUNCTION public.blade_save_record(p_provider uuid, p_entity text, p_id uuid, p_values jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE rid uuid; cid uuid; bid uuid;
BEGIN
 IF NOT public.blade_owns_provider(p_provider) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
 rid:=COALESCE(p_id,gen_random_uuid());
 IF p_entity='service' THEN
  IF length(trim(p_values->>'name')) NOT BETWEEN 2 AND 150 OR NOT (p_values ? 'price') OR NOT (p_values ? 'duration_minutes') OR (p_values->>'price')::numeric<0 OR (p_values->>'price')::text IN ('NaN','Infinity','-Infinity') OR (p_values->>'duration_minutes')::int NOT BETWEEN 1 AND 1440 THEN RAISE EXCEPTION 'Invalid service'; END IF;
  IF p_id IS NULL THEN INSERT INTO public.services(id,provider_id,name,description,price,duration_minutes,is_active) VALUES(rid,p_provider,trim(p_values->>'name'),p_values->>'description',(p_values->>'price')::numeric,(p_values->>'duration_minutes')::int,(p_values->>'is_active')::boolean);
  ELSE UPDATE public.services SET name=trim(p_values->>'name'),description=p_values->>'description',price=(p_values->>'price')::numeric,duration_minutes=(p_values->>'duration_minutes')::int,is_active=(p_values->>'is_active')::boolean WHERE id=rid AND provider_id=p_provider; IF NOT FOUND THEN RAISE EXCEPTION 'Service not owned'; END IF; END IF;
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

CREATE OR REPLACE FUNCTION public.blade_provider_bundle()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid; result jsonb;
BEGIN
 SELECT id INTO pid FROM public.blade_providers WHERE user_id=auth.uid();
 IF pid IS NULL OR NOT public.blade_owns_provider(pid) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
 SELECT jsonb_build_object('provider_id',pid,
 'services',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name) FROM public.services s WHERE provider_id=pid),'[]'::jsonb),
 'pricing',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.pricing_settings s WHERE provider_id=pid),'[]'::jsonb),
 'clients',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name) FROM public.clients s WHERE provider_id=pid),'[]'::jsonb),
 'bookings',COALESCE((SELECT jsonb_agg(to_jsonb(s)||jsonb_build_object('services',jsonb_build_object('name',v.name))) FROM public.bookings s JOIN public.services v ON v.id=s.service_id WHERE s.provider_id=pid),'[]'::jsonb),
 'work',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.prestations s WHERE provider_id=pid),'[]'::jsonb),
 'templates',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.email_templates s WHERE provider_id=pid),'[]'::jsonb),
 'merges',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.client_merges s WHERE provider_id=pid),'[]'::jsonb)) INTO result;
 RETURN result;
END; $function$;

CREATE OR REPLACE FUNCTION public.blade_public_page(p_provider uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := COALESCE(p_provider, public.blade_lcs_provider_id()); pr record; pg jsonb; is_lcs boolean; v_locked boolean;
BEGIN
  SELECT id, display_name INTO pr FROM public.blade_providers WHERE id = pid AND status = 'active';
  IF pr.id IS NULL THEN RETURN NULL; END IF;
  is_lcs := pid = public.blade_lcs_provider_id();
  SELECT to_jsonb(p) - 'provider_id' INTO pg FROM public.blade_provider_pages p WHERE provider_id = pid;
  -- Vitrine et Salon : plan Premium. Sinon les visiteurs voient le modèle classique, sans réécrire la donnée ;
  -- le propriétaire garde la vraie valeur (son éditeur la renvoie telle quelle et ne l'efface pas).
  v_locked := COALESCE(pg->>'layout' IN ('vitrine','salon') AND public.blade_effective_plan(pid) <> 'premium', false);
  IF v_locked AND pid IS DISTINCT FROM public.blade_my_provider_id() THEN pg := jsonb_set(pg, '{layout}', '"classique"'); END IF;
  RETURN jsonb_build_object(
    'provider_id', pid, 'name', COALESCE(pr.display_name, 'Professionnel'), 'is_lcs', is_lcs, 'page', pg,
    'is_premium', public.blade_effective_plan(pid) = 'premium', 'layout_locked', v_locked,
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'duration_minutes', s.duration_minutes) ORDER BY s.price)
                 FROM public.services s WHERE s.provider_id = pid AND s.is_active), '[]'::jsonb),
    'reviews', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.created_at DESC) FROM (
                 SELECT r.created_at, jsonb_build_object('id', r.id, 'client_name', r.client_name, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at) AS x
                 FROM public.reviews r LEFT JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = pid OR (r.booking_id IS NULL AND is_lcs) ORDER BY r.created_at DESC LIMIT 30) t), '[]'::jsonb),
    'hours', CASE WHEN is_lcs THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('day_of_week', c.day_of_week, 'start_time', c.start_time, 'end_time', c.end_time, 'mode', c.mode) ORDER BY c.day_of_week, c.start_time)
                 FROM public.calendar_settings c WHERE c.is_available), '[]'::jsonb) ELSE '[]'::jsonb END);
END $function$;

DO $v$
BEGIN
  IF md5(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure)) <> '9110704beec1ee4da5bf621a81aa7737'
     OR md5(pg_get_functiondef('public.blade_provider_bundle()'::regprocedure)) <> 'b0dbc9f86dd4794929f5bc8e79ac4912'
     OR md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure)) <> 'fe2bf4ed7860751ecd786048b5c75428' THEN
    RAISE EXCEPTION 'Retour arrière annulé : les définitions restaurées ne correspondent pas aux originales';
  END IF;
END $v$;

-- 2. RPC de catégories (aucune donnée).
DROP FUNCTION public.blade_save_service_category(uuid, text);
DROP FUNCTION public.blade_delete_service_category(uuid);
DROP FUNCTION public.blade_reorder_service_categories(uuid[]);

-- 3. La colonne est renommée, jamais supprimée.
ALTER TABLE public.services RENAME COLUMN category_id TO category_id_retire;
ALTER INDEX public.services_category_id_idx RENAME TO services_category_id_retire_idx;
ALTER TABLE public.services RENAME CONSTRAINT services_category_id_fkey TO services_category_id_retire_fkey;
COMMENT ON COLUMN public.services.category_id_retire IS 'Ancienne catégorie de la prestation, mise hors service par 01_categories_prestations.rollback.sql ; plus lue ni écrite.';

-- 4. La table est renommée, jamais supprimée.
DO $r$
DECLARE d text := to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYYMMDD'); t text;
BEGIN
  t := 'blade_service_categories_rollback_' || d;
  EXECUTE format('ALTER TABLE public.blade_service_categories RENAME TO %I', t);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_service_categories_pkey TO %I', t, 'blade_service_categories_pkey_rb_' || d);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_service_categories_provider_id_fkey TO %I', t, 'blade_service_categories_provider_id_fkey_rb_' || d);
  EXECUTE format('ALTER TABLE public.%I RENAME CONSTRAINT blade_service_categories_name_check TO %I', t, 'blade_service_categories_name_check_rb_' || d);
  EXECUTE format('ALTER INDEX public.blade_service_categories_provider_name_key RENAME TO %I', 'blade_service_categories_provider_name_key_rb_' || d);
  EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  EXECUTE format('COMMENT ON TABLE public.%I IS %L', t,
    'Catégories de prestations mises hors service par 01_categories_prestations.rollback.sql (' || d || ') ; conservées, service_role seulement.');
END $r$;

COMMIT;
