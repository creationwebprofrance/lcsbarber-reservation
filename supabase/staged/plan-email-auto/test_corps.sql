-- Corps du test, exécuté entre la migration et le rollback, le tout annulé (voir README).
CREATE TEMP TABLE t_res(n int, r text) ON COMMIT DROP;
DO $t$
DECLARE a uuid; lot jsonb; n int; x text;
BEGIN
  SELECT count(*) INTO n FROM public.blade_plan_notices_due(); INSERT INTO t_res VALUES (1, 'à prévenir au départ : ' || n);
  IF EXISTS (SELECT FROM public.blade_plan_notices_due() d JOIN public.blade_providers p ON p.id = d.provider_id
             WHERE public.has_role(p.user_id, 'superadmin'::public.app_role)) THEN RAISE EXCEPTION 'superadmin inclus'; END IF;
  lot := public.blade_claim_plan_notices(20);
  IF jsonb_array_length(lot) <> n THEN RAISE EXCEPTION 'lot %', jsonb_array_length(lot); END IF;
  IF public.blade_claim_plan_notices(20) <> '[]'::jsonb THEN RAISE EXCEPTION 'double envoi'; END IF;
  a := (lot->0->>'provider_id')::uuid;
  UPDATE public.blade_plan_notices SET last_try_at = now() - interval '61 minutes' WHERE provider_id = a;
  lot := public.blade_claim_plan_notices(20);
  IF jsonb_array_length(lot) <> 1 OR (lot->0->>'attempt')::int <> 2 THEN RAISE EXCEPTION 'nouvel essai %', lot; END IF;
  PERFORM public.blade_plan_notice_sent(a, lot->0->>'comp_plan', (lot->0->>'comp_until')::timestamptz);
  IF EXISTS (SELECT FROM public.blade_plan_notices_due() WHERE provider_id = a) THEN RAISE EXCEPTION 'encore dû après envoi'; END IF;
  -- même offre réenregistrée : rien ; durée changée : e-mail ; échéance passée : e-mail de fin ; retour à rien : une fois
  UPDATE public.blade_subscriptions SET comp_plan = comp_plan WHERE provider_id = a;
  IF EXISTS (SELECT FROM public.blade_plan_notices_due() WHERE provider_id = a) THEN RAISE EXCEPTION 'dû sans changement'; END IF;
  UPDATE public.blade_subscriptions SET comp_until = now() + interval '30 days' WHERE provider_id = a;
  IF NOT EXISTS (SELECT FROM public.blade_plan_notices_due() WHERE provider_id = a) THEN RAISE EXCEPTION 'durée ignorée'; END IF;
  UPDATE public.blade_subscriptions SET comp_until = now() - interval '1 minute' WHERE provider_id = a;
  SELECT coalesce(d.comp_plan, 'fin') INTO x FROM public.blade_plan_notices_due() d WHERE provider_id = a;
  IF x IS DISTINCT FROM 'fin' THEN RAISE EXCEPTION 'échéance %', x; END IF;
  PERFORM public.blade_plan_notice_sent(a, NULL, NULL);
  UPDATE public.blade_subscriptions SET comp_plan = NULL, comp_until = NULL WHERE provider_id = a;
  IF EXISTS (SELECT FROM public.blade_plan_notices_due() WHERE provider_id = a) THEN RAISE EXCEPTION 'fin annoncée deux fois'; END IF;
  IF has_function_privilege('anon', 'public.blade_claim_plan_notices(integer)', 'execute')
    OR has_function_privilege('authenticated', 'public.blade_claim_plan_notices(integer)', 'execute')
    OR has_function_privilege('authenticated', 'public.blade_plan_notice_sent(uuid,text,timestamptz)', 'execute')
    OR has_function_privilege('authenticated', 'public.blade_plan_notices_due()', 'execute')
    OR has_table_privilege('authenticated', 'public.blade_plan_notices', 'select')
    OR NOT has_function_privilege('service_role', 'public.blade_claim_plan_notices(integer)', 'execute') THEN RAISE EXCEPTION 'droits'; END IF;
  EXECUTE 'EXPLAIN ' || (SELECT rtrim(btrim(command, E' \n\r'), ';') FROM cron.job WHERE jobname = 'blade-plan-notices');
  INSERT INTO t_res VALUES (2, 'réservation unique, nouvel essai, durée, échéance, fin, droits, cron : OK');
END $t$;
