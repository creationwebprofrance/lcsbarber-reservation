-- Catégories de prestations propres à chaque prestataire (ex. « Pose perruque », « Locks »),
-- affichées en groupes repliables sur la page publique. Ouvert à tous les plans.
-- NON APPLIQUÉ. À appliquer après relecture de Cerbère et accord de l'utilisateur, AVANT de pousser
-- le front qui appelle les nouvelles RPC (sinon l'écran des catégories échoue ; le reste du site
-- ignore simplement les clés absentes).
--
-- Ce que fait la migration (purement additive : aucune donnée existante modifiée ni supprimée) :
--   1. Table public.blade_service_categories (id, provider_id → blade_providers ON DELETE CASCADE,
--      name 1 à 60 caractères après btrim, position, created_at). Index unique
--      (provider_id, lower(btrim(name))). RLS activée, AUCUNE politique, REVOKE ALL de PUBLIC, anon,
--      authenticated : accès uniquement par les RPC ci-dessous (et service_role).
--      ÉCART À LA RÈGLE « politique RESTRICTIVE Blade scoped » : volontaire (contrat « aucune
--      politique », comme blade_reviews et blade_plan_prices) ; sans droit ni politique PERMISSIVE,
--      anon et authenticated ne voient et n'écrivent rien.
--   2. Colonne public.services.category_id uuid NULL → blade_service_categories(id) ON DELETE SET NULL
--      (+ index services_category_id_idx). Les 5 prestations existantes prennent NULL (« sans
--      catégorie ») : leur affichage ne change pas.
--   3. RPC (SECURITY DEFINER, search_path public, prestataire = blade_my_provider_id(), refus si NULL ou
--      NOT blade_owns_provider) ; EXECUTE authenticated seulement (REVOKE PUBLIC, anon, service_role) :
--      - blade_save_service_category(p_id uuid, p_name text) → uuid : nom btrim 1 à 60 ('Invalid
--        category') ; p_id NULL → insertion à position max+1, plafond 30 par prestataire sous
--        pg_advisory_xact_lock ('Category limit reached') ; sinon renommage de SA catégorie seulement
--        ('Category not owned'). Doublon (insensible à la casse et aux espaces de bord) → 'Category exists'.
--      - blade_delete_service_category(p_id uuid) → void : sa catégorie seulement ; ses prestations
--        restent (category_id passe à NULL par la FK).
--      - blade_reorder_service_categories(p_ids uuid[]) → void : chaque id (non NULL, sans doublon) doit
--        appartenir au prestataire ('Category not owned' / 'Invalid order') ; position = rang (1, 2, …).
--   4. blade_save_record (branche 'service' seulement) : p_values->>'category_id' optionnel ('' ou
--      null → NULL) ; non NULL → doit appartenir à p_provider ('Category not owned'). Insertion : stocké.
--      Mise à jour : category_id n'est modifié que si la clé est présente dans p_values.
--   5. blade_provider_bundle : clé 'categories' = [{id, name, position}] triée par position puis name.
--   6. blade_public_page : 'category_id' dans chaque service, clé 'categories' = [{id, name}] triée par
--      position puis name, limitée aux catégories ayant au moins une prestation active.
--   Les fonctions 4 à 6 sont reprises de pg_get_functiondef (2026-12-09) avec seulement ces lignes
--   changées ; CREATE OR REPLACE conserve propriétaire et droits (save_record et bundle : authenticated,
--   service_role ; public_page : PUBLIC, anon, authenticated, service_role).
--
-- Risques :
--   - Verrous brefs : ALTER TABLE services (ajout de colonne nullable + FK, 5 lignes) ; lock_timeout 5 s.
--   - Le nom des catégories ayant une prestation active est public (page publique), comme le nom des
--     prestations : ne doit contenir aucune donnée personnelle.
--   - L'écriture directe dans services reste ouverte aux politiques existantes (« Admins can manage
--     services ») : la FK ne vérifie pas que la catégorie appartient au même prestataire ; seules les RPC
--     le contrôlent. Les identifiants de catégories d'autrui ne sont lisibles que via les pages publiques.
--
-- Contrôle préalable : doit renvoyer 0 ligne (sinon, ne pas appliquer et faire reprendre par Dédale).
--   SELECT 'table existe deja : public.blade_service_categories' WHERE to_regclass('public.blade_service_categories') IS NOT NULL
--   UNION ALL SELECT 'ancienne table de retour arriere presente : ' || relname FROM pg_class
--     WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'blade\_service\_categories\_rollback\_%'
--   UNION ALL SELECT 'colonne deja presente : services.' || column_name FROM information_schema.columns
--     WHERE table_schema = 'public' AND table_name = 'services' AND column_name IN ('category_id', 'category_id_retire')
--   UNION ALL SELECT 'fonction existe deja : ' || proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
--     AND proname IN ('blade_save_service_category', 'blade_delete_service_category', 'blade_reorder_service_categories')
--   UNION ALL SELECT 'fonction modifiee depuis la preparation : ' || p.proname FROM pg_proc p
--     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('blade_save_record', 'blade_provider_bundle', 'blade_public_page')
--     AND md5(pg_get_functiondef(p.oid)) NOT IN ('9110704beec1ee4da5bf621a81aa7737', 'b0dbc9f86dd4794929f5bc8e79ac4912', 'fe2bf4ed7860751ecd786048b5c75428')
--   UNION ALL SELECT 'objet attendu absent : ' || t FROM unnest(ARRAY['public.blade_providers', 'public.services']) t WHERE to_regclass(t) IS NULL
--   UNION ALL SELECT 'fonction attendue absente : ' || f FROM unnest(ARRAY['public.blade_my_provider_id()', 'public.blade_owns_provider(uuid)']) f
--     WHERE to_regprocedure(f) IS NULL;
-- La même garde est rejouée en tête de la transaction.
--
-- Application : env -u SUPABASE_ACCESS_TOKEN node scripts/supabase-sql.mjs supabase/staged/categories-prestations/01_categories_prestations.sql
-- Retour arrière : 01_categories_prestations.rollback.sql (restaure les 3 fonctions, supprime les 3 RPC,
-- renomme la colonne category_id_retire et la table blade_service_categories_rollback_AAAAMMJJ).

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regclass('public.blade_service_categories') IS NOT NULL THEN
    RAISE EXCEPTION 'Migration annulée : public.blade_service_categories existe déjà';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace
      AND relname LIKE 'blade\_service\_categories\_rollback\_%') THEN
    RAISE EXCEPTION 'Migration annulée : une table blade_service_categories_rollback existe (retour arrière précédent à traiter d''abord)';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'services'
      AND column_name IN ('category_id', 'category_id_retire')) THEN
    RAISE EXCEPTION 'Migration annulée : services.category_id ou category_id_retire existe déjà';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('blade_save_service_category', 'blade_delete_service_category', 'blade_reorder_service_categories')) THEN
    RAISE EXCEPTION 'Migration annulée : une des nouvelles fonctions existe déjà';
  END IF;
  IF to_regprocedure('public.blade_my_provider_id()') IS NULL OR to_regprocedure('public.blade_owns_provider(uuid)') IS NULL
     OR to_regclass('public.blade_providers') IS NULL OR to_regclass('public.services') IS NULL THEN
    RAISE EXCEPTION 'Migration annulée : objet attendu absent';
  END IF;
  IF (SELECT md5(pg_get_functiondef('public.blade_save_record(uuid,text,uuid,jsonb)'::regprocedure))) IS DISTINCT FROM '9110704beec1ee4da5bf621a81aa7737'
     OR (SELECT md5(pg_get_functiondef('public.blade_provider_bundle()'::regprocedure))) IS DISTINCT FROM 'b0dbc9f86dd4794929f5bc8e79ac4912'
     OR (SELECT md5(pg_get_functiondef('public.blade_public_page(uuid)'::regprocedure))) IS DISTINCT FROM 'fe2bf4ed7860751ecd786048b5c75428' THEN
    RAISE EXCEPTION 'Migration annulée : blade_save_record, blade_provider_bundle ou blade_public_page a changé depuis la préparation';
  END IF;
END $g$;

-- 1. Catégories.
CREATE TABLE public.blade_service_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  name text NOT NULL CONSTRAINT blade_service_categories_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  position int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX blade_service_categories_provider_name_key
  ON public.blade_service_categories (provider_id, lower(btrim(name)));
COMMENT ON TABLE public.blade_service_categories IS 'Catégories de prestations propres à chaque prestataire. Écrites seulement par blade_save_service_category, blade_delete_service_category, blade_reorder_service_categories ; lues via blade_provider_bundle (propriétaire) et blade_public_page (catégories ayant une prestation active).';

ALTER TABLE public.blade_service_categories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_service_categories FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.blade_service_categories TO service_role;

-- 2. Rattachement des prestations.
ALTER TABLE public.services
  ADD COLUMN category_id uuid NULL
  CONSTRAINT services_category_id_fkey REFERENCES public.blade_service_categories(id) ON DELETE SET NULL;
CREATE INDEX services_category_id_idx ON public.services (category_id);

-- 3. RPC des catégories.
CREATE FUNCTION public.blade_save_service_category(p_id uuid, p_name text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := public.blade_my_provider_id(); v_name text := btrim(p_name); rid uuid; n int;
BEGIN
  IF pid IS NULL OR NOT public.blade_owns_provider(pid) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
  IF v_name IS NULL OR length(v_name) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'Invalid category'; END IF;
  BEGIN
    IF p_id IS NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('blade_service_categories:' || pid::text, 0));
      SELECT count(*) INTO n FROM public.blade_service_categories WHERE provider_id = pid;
      IF n >= 30 THEN RAISE EXCEPTION 'Category limit reached'; END IF;
      INSERT INTO public.blade_service_categories(provider_id, name, position)
      VALUES (pid, v_name, (SELECT COALESCE(max(c.position), 0) + 1 FROM public.blade_service_categories c WHERE c.provider_id = pid))
      RETURNING id INTO rid;
    ELSE
      UPDATE public.blade_service_categories SET name = v_name WHERE id = p_id AND provider_id = pid RETURNING id INTO rid;
      IF rid IS NULL THEN RAISE EXCEPTION 'Category not owned'; END IF;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Category exists';
  END;
  RETURN rid;
END $function$;

CREATE FUNCTION public.blade_delete_service_category(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := public.blade_my_provider_id();
BEGIN
  IF pid IS NULL OR NOT public.blade_owns_provider(pid) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
  DELETE FROM public.blade_service_categories WHERE id = p_id AND provider_id = pid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Category not owned'; END IF;
END $function$;

CREATE FUNCTION public.blade_reorder_service_categories(p_ids uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE pid uuid := public.blade_my_provider_id();
BEGIN
  IF pid IS NULL OR NOT public.blade_owns_provider(pid) THEN RAISE EXCEPTION 'Provider access denied'; END IF;
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN; END IF;
  IF cardinality(p_ids) > 30 OR cardinality(p_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_ids) x WHERE x IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid order';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('blade_service_categories:' || pid::text, 0));
  IF EXISTS (SELECT 1 FROM unnest(p_ids) x
             WHERE NOT EXISTS (SELECT 1 FROM public.blade_service_categories c WHERE c.id = x AND c.provider_id = pid)) THEN
    RAISE EXCEPTION 'Category not owned';
  END IF;
  UPDATE public.blade_service_categories c SET position = o.ord
  FROM unnest(p_ids) WITH ORDINALITY AS o(id, ord)
  WHERE c.id = o.id AND c.provider_id = pid;
END $function$;

REVOKE ALL ON FUNCTION public.blade_save_service_category(uuid, text) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.blade_delete_service_category(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.blade_reorder_service_categories(uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.blade_save_service_category(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.blade_delete_service_category(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.blade_reorder_service_categories(uuid[]) TO authenticated;

-- 4. blade_save_record : reprise de pg_get_functiondef (md5 9110704beec1ee4da5bf621a81aa7737) ;
--    changements : v_cat dans DECLARE, contrôle de la catégorie et category_id dans la branche 'service'.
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

-- 5. blade_provider_bundle : reprise de pg_get_functiondef (md5 b0dbc9f86dd4794929f5bc8e79ac4912) ;
--    changement : clé 'categories' ajoutée après 'services'.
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
 'categories',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'name',c.name,'position',c.position) ORDER BY c.position, c.name) FROM public.blade_service_categories c WHERE c.provider_id=pid),'[]'::jsonb),
 'pricing',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.pricing_settings s WHERE provider_id=pid),'[]'::jsonb),
 'clients',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name) FROM public.clients s WHERE provider_id=pid),'[]'::jsonb),
 'bookings',COALESCE((SELECT jsonb_agg(to_jsonb(s)||jsonb_build_object('services',jsonb_build_object('name',v.name))) FROM public.bookings s JOIN public.services v ON v.id=s.service_id WHERE s.provider_id=pid),'[]'::jsonb),
 'work',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.prestations s WHERE provider_id=pid),'[]'::jsonb),
 'templates',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.email_templates s WHERE provider_id=pid),'[]'::jsonb),
 'merges',COALESCE((SELECT jsonb_agg(to_jsonb(s)) FROM public.client_merges s WHERE provider_id=pid),'[]'::jsonb)) INTO result;
 RETURN result;
END; $function$;

-- 6. blade_public_page : reprise de pg_get_functiondef (md5 fe2bf4ed7860751ecd786048b5c75428) ;
--    changements : 'category_id' dans chaque service, clé 'categories' ajoutée après 'services'.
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
    'services', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'description', s.description, 'price', s.price, 'duration_minutes', s.duration_minutes, 'category_id', s.category_id) ORDER BY s.price)
                 FROM public.services s WHERE s.provider_id = pid AND s.is_active), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.position, c.name)
                 FROM public.blade_service_categories c WHERE c.provider_id = pid
                 AND EXISTS (SELECT 1 FROM public.services s WHERE s.category_id = c.id AND s.provider_id = pid AND s.is_active)), '[]'::jsonb),
    'reviews', COALESCE((SELECT jsonb_agg(t.x ORDER BY t.created_at DESC) FROM (
                 SELECT r.created_at, jsonb_build_object('id', r.id, 'client_name', r.client_name, 'rating', r.rating, 'comment', r.comment, 'created_at', r.created_at) AS x
                 FROM public.reviews r LEFT JOIN public.bookings b ON b.id = r.booking_id
                 WHERE b.provider_id = pid OR (r.booking_id IS NULL AND is_lcs) ORDER BY r.created_at DESC LIMIT 30) t), '[]'::jsonb),
    'hours', CASE WHEN is_lcs THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('day_of_week', c.day_of_week, 'start_time', c.start_time, 'end_time', c.end_time, 'mode', c.mode) ORDER BY c.day_of_week, c.start_time)
                 FROM public.calendar_settings c WHERE c.is_available), '[]'::jsonb) ELSE '[]'::jsonb END);
END $function$;

COMMIT;
