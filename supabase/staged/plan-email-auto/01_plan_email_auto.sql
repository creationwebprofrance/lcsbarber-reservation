-- E-mail automatique au prestataire quand son plan offert change (offert, modifié, retiré ou arrivé à sa fin).
-- La base compare l'offre en cours au dernier état annoncé ; le cron n'appelle blade-daily que s'il y a un écart.
-- ORDRE : déployer blade-daily (branche job=plan_notices) AVANT ce fichier, sinon l'ancienne version
-- lancerait toute la tâche quotidienne à chaque appel.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $garde$
BEGIN
  IF to_regclass('public.blade_plan_notices') IS NOT NULL OR to_regprocedure('public.blade_claim_plan_notices(integer)') IS NOT NULL
    OR EXISTS (SELECT FROM cron.job WHERE jobname = 'blade-plan-notices') THEN
    RAISE EXCEPTION 'Déjà installé';
  END IF;
  IF NOT EXISTS (SELECT FROM vault.decrypted_secrets WHERE name = 'reminders_cron_secret') THEN
    RAISE EXCEPTION 'Secret reminders_cron_secret absent du coffre';
  END IF;
END $garde$;

-- Dernière offre annoncée par e-mail. Privée : service role seulement.
CREATE TABLE public.blade_plan_notices (
  provider_id uuid PRIMARY KEY REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  comp_plan text CHECK (comp_plan IN ('pro','premium')),
  comp_until timestamptz,
  sent_at timestamptz,
  last_try_at timestamptz,
  attempts integer NOT NULL DEFAULT 0
);
ALTER TABLE public.blade_plan_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_plan_notices FROM PUBLIC, anon, authenticated, service_role;

-- Prestataires dont l'offre en cours diffère de la dernière annonce. Une offre échue vaut « aucune offre ».
-- Après un échec, nouvel essai une heure plus tard. Le superadmin est déjà Premium : pas d'e-mail.
CREATE FUNCTION public.blade_plan_notices_due()
RETURNS TABLE (provider_id uuid, comp_plan text, comp_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
  SELECT p.id, o.plan, o.until
  FROM public.blade_providers p
  JOIN public.blade_subscriptions s ON s.provider_id = p.id
  LEFT JOIN public.blade_plan_notices n ON n.provider_id = p.id
  CROSS JOIN LATERAL (SELECT s.comp_plan IS NOT NULL AND (s.comp_until IS NULL OR s.comp_until > now()) AS actif) a
  CROSS JOIN LATERAL (SELECT CASE WHEN a.actif THEN s.comp_plan END AS plan, CASE WHEN a.actif THEN s.comp_until END AS until) o
  WHERE (o.plan IS DISTINCT FROM n.comp_plan OR o.until IS DISTINCT FROM n.comp_until)
    AND coalesce(btrim(p.email), '') <> ''
    AND NOT public.has_role(p.user_id, 'superadmin'::public.app_role)
    AND (n.last_try_at IS NULL OR n.last_try_at < now() - interval '1 hour')
$f$;

-- Réserve un lot : deux appels simultanés ne peuvent pas envoyer le même e-mail.
CREATE FUNCTION public.blade_claim_plan_notices(p_limit integer DEFAULT 10)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE lot jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('blade_plan_notices'));
  WITH due AS (
    SELECT * FROM public.blade_plan_notices_due() ORDER BY provider_id LIMIT least(greatest(p_limit, 1), 20)
  ), pris AS (
    INSERT INTO public.blade_plan_notices AS n (provider_id, last_try_at, attempts)
    SELECT d.provider_id, now(), 1 FROM due d
    ON CONFLICT (provider_id) DO UPDATE SET last_try_at = now(), attempts = n.attempts + 1
    RETURNING n.provider_id, n.attempts
  )
  SELECT jsonb_agg(jsonb_build_object('provider_id', d.provider_id, 'email', p.email, 'name', p.display_name,
      'plan', s.plan, 'status', s.status, 'comp_plan', d.comp_plan, 'comp_until', d.comp_until,
      'effective_plan', public.blade_effective_plan(d.provider_id), 'attempt', x.attempts))
    INTO lot
    FROM due d JOIN pris x USING (provider_id)
    JOIN public.blade_providers p ON p.id = d.provider_id
    JOIN public.blade_subscriptions s ON s.provider_id = d.provider_id;
  RETURN coalesce(lot, '[]'::jsonb);
END $f$;

-- Enregistre exactement l'offre annoncée : si elle a changé entre-temps, un nouvel e-mail partira.
CREATE FUNCTION public.blade_plan_notice_sent(p_provider uuid, p_plan text, p_until timestamptz)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
  UPDATE public.blade_plan_notices SET comp_plan = p_plan, comp_until = p_until, sent_at = now(), last_try_at = NULL
  WHERE provider_id = p_provider
$f$;

REVOKE ALL ON FUNCTION public.blade_plan_notices_due(), public.blade_claim_plan_notices(integer),
  public.blade_plan_notice_sent(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_claim_plan_notices(integer), public.blade_plan_notice_sent(uuid, text, timestamptz) TO service_role;

-- Prestataires déjà prévenus avec le bouton manuel (clé présente dans le quota) : pas de second e-mail.
INSERT INTO public.blade_plan_notices (provider_id, comp_plan, comp_until, sent_at)
SELECT s.provider_id, s.comp_plan, s.comp_until, now() FROM public.blade_subscriptions s
WHERE s.comp_plan IS NOT NULL AND EXISTS (
  SELECT FROM public.blade_email_quota q
  WHERE md5('blade-plan-' || s.provider_id || '-' || trim(both '"' FROM to_json(s.updated_at)::text)) = ANY (q.key_hashes));

SELECT cron.schedule('blade-plan-notices', '*/2 * * * *', $cron$
  SELECT net.http_post(
    url := 'https://qgtbedvpxpadpqxrkzzx.supabase.co/functions/v1/blade-daily',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'reminders_cron_secret')
    ),
    body := '{"job":"plan_notices"}'::jsonb,
    timeout_milliseconds := 30000
  ) WHERE EXISTS (SELECT FROM public.blade_plan_notices_due());
$cron$);
COMMIT;
