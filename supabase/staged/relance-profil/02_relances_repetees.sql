-- Relances répétées des profils incomplets : le délai de 7 jours devient une protection de
-- 5 minutes contre le double clic (envoi confirmé ou encore en attente). Droits, accès
-- superadmin et désinscriptions inchangés. À appliquer avant le front.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.blade_incomplete_profiles()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF public.is_superadmin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(to_jsonb(t) || to_jsonb(history) ORDER BY t.name, t.provider_id), '[]'::jsonb)
    FROM public.blade_profile_reminder_targets(NULL) t
    CROSS JOIN LATERAL (
      SELECT max(r.sent_at) AS last_sent_at, count(r.sent_at) AS reminder_count,
             count(*) FILTER (WHERE r.sent_at IS NULL AND r.failed_at IS NULL
                              AND r.reserved_at > statement_timestamp() - interval '5 minutes') > 0 AS pending
      FROM public.blade_profile_reminders r WHERE r.provider_id = t.provider_id
    ) history
  );
END $function$;

CREATE OR REPLACE FUNCTION public.blade_reserve_profile_reminder(p_provider uuid, p_sender uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE recipient text; target record; reservation uuid; cutoff timestamptz; blocked text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_sender AND role = 'superadmin') THEN
    RAISE EXCEPTION 'Réservé au superadmin' USING ERRCODE = '42501';
  END IF;
  SELECT nullif(trim(p.email), '') INTO recipient
    FROM public.blade_providers p WHERE p.id = p_provider AND p.status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('reason', 'ineligible'); END IF;
  SELECT * INTO target FROM public.blade_profile_reminder_targets(p_provider);
  IF NOT FOUND THEN RETURN jsonb_build_object('reason', 'ineligible'); END IF;
  IF target.opted_out THEN RETURN jsonb_build_object('reason', 'opted_out'); END IF;
  IF recipient IS NULL THEN RETURN jsonb_build_object('reason', 'no_email'); END IF;
  cutoff := clock_timestamp() - interval '5 minutes';
  -- Un seul instantané, même si un envoi est confirmé pendant la lecture.
  SELECT CASE WHEN r.sent_at IS NULL THEN 'pending' ELSE 'cooldown' END INTO blocked
    FROM public.blade_profile_reminders r
    WHERE r.provider_id = p_provider AND (r.sent_at > cutoff OR
      (r.sent_at IS NULL AND r.failed_at IS NULL AND r.reserved_at > cutoff))
    LIMIT 1;
  IF FOUND THEN RETURN jsonb_build_object('reason', blocked); END IF;
  INSERT INTO public.blade_profile_reminders(provider_id, sent_by, missing)
    VALUES (p_provider, p_sender, target.missing) RETURNING id INTO reservation;
  RETURN jsonb_build_object('id', reservation, 'email', recipient, 'missing', target.missing);
END $function$;

COMMIT;
