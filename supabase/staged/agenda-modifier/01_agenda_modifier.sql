-- Agenda pro, appliqué le 2026-12-23. Installer avant blade-notify et le front.
-- Un déplacement réarme les rappels. Le trajet périmé et son lien sont retirés.
-- Contrôle préalable (zéro ligne attendue) : exécuter le SELECT de la garde.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, public, pg_temp;

DO $garde$
DECLARE anomalie text;
BEGIN
  FOR anomalie IN
    SELECT t FROM unnest(ARRAY['public.blade_booking_changes', 'public.blade_booking_changes_retire']) t
      WHERE to_regclass(t) IS NOT NULL
    UNION ALL SELECT proname::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('blade_update_unavailability', 'blade_pro_update_booking', 'blade_claim_booking_change')
    UNION ALL SELECT t FROM unnest(ARRAY['public.blade_provider_unavailability', 'public.blade_trips']) t
      WHERE to_regclass(t) IS NULL
    UNION ALL SELECT col FROM unnest(ARRAY['city_normalized', 'blade_duration_minutes', 'blade_reminder_sent_at',
      'reminder_day_sent_at', 'reminder_2h_sent_at']) col
      WHERE NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.bookings'::regclass
        AND attname = col AND NOT attisdropped)
  LOOP
    RAISE EXCEPTION 'Installation annulée, vérifie le schéma (%).', anomalie;
  END LOOP;
END
$garde$;

CREATE TABLE public.blade_booking_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
  provider_id uuid NOT NULL REFERENCES public.blade_providers(id) ON DELETE CASCADE,
  changed_by uuid NOT NULL,
  old_date date NOT NULL,
  old_time time NOT NULL,
  old_service_id uuid NOT NULL,
  old_duration integer NOT NULL,
  old_price numeric NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Distingue une correction de coordonnées sans conserver l'adresse.
  notify boolean NOT NULL,
  notified_at timestamptz
);
CREATE INDEX blade_booking_changes_booking_idx ON public.blade_booking_changes (booking_id, created_at DESC);
ALTER TABLE public.blade_booking_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.blade_booking_changes FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.blade_update_unavailability(
  p_id uuid, p_date date, p_start time, p_end time, p_note text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $indispo$
DECLARE
  pid uuid := public.blade_my_provider_id();
  local_start timestamp;
  local_end timestamp;
  a timestamptz;
  b timestamptz;
  previous public.blade_provider_unavailability%ROWTYPE;
BEGIN
  IF pid IS NULL OR public.blade_owns_provider(pid) IS NOT TRUE THEN
    RAISE EXCEPTION 'Compte prestataire non actif' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('blade_provider_unavailability:' || pid::text, 0));
  SELECT * INTO previous FROM public.blade_provider_unavailability
    WHERE id = p_id AND provider_id = pid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Indisponibilité introuvable' USING ERRCODE = '42501';
  END IF;
  IF (previous.ends_at AT TIME ZONE 'Europe/Paris') >
     (previous.starts_at AT TIME ZONE 'Europe/Paris')::date + 1 THEN
    RAISE EXCEPTION 'Tu peux seulement retirer cette indisponibilité de plusieurs jours.' USING ERRCODE = '22023';
  END IF;
  IF p_date IS NULL OR NOT isfinite(p_date) OR (p_start IS NULL) <> (p_end IS NULL)
     OR p_start = time '24:00' OR p_start = p_end OR char_length(p_note) > 200 THEN
    RAISE EXCEPTION 'Vérifie la date, les heures et la longueur de ta note.' USING ERRCODE = '22023';
  END IF;
  local_start := p_date + coalesce(p_start, time '00:00');
  local_end := CASE WHEN p_end IS NULL OR p_end = time '00:00' THEN (p_date + 1)::timestamp ELSE p_date + p_end END;
  a := local_start AT TIME ZONE 'Europe/Paris';
  b := local_end AT TIME ZONE 'Europe/Paris';
  IF b <= a OR b <= now() OR a AT TIME ZONE 'Europe/Paris' <> local_start
     OR b AT TIME ZONE 'Europe/Paris' <> local_end THEN
    RAISE EXCEPTION 'Choisis une plage valide qui ne soit pas déjà terminée.' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(*) FROM public.blade_provider_unavailability u
      WHERE u.provider_id = pid AND u.id <> p_id AND u.ends_at > now()) >= 200 THEN
    RAISE EXCEPTION 'Tu as déjà 200 indisponibilités à venir : supprime-en une avant d''en ajouter.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.blade_provider_unavailability SET starts_at = a, ends_at = b, note = nullif(btrim(p_note), '')
    WHERE id = p_id AND provider_id = pid;
END
$indispo$;
REVOKE ALL ON FUNCTION public.blade_update_unavailability(uuid,date,time,time,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_update_unavailability(uuid,date,time,time,text) TO authenticated;

CREATE FUNCTION public.blade_pro_update_booking(
  p_booking uuid, p_service uuid, p_date date, p_time time, p_duration integer,
  p_price numeric, p_name text, p_phone text, p_address text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $modifier$
DECLARE
  pid uuid;
  original public.bookings%ROWTYPE;
  today date;
  appointment timestamptz;
  moved boolean;
  previous_duration integer;
  v_name text;
  v_phone text;
  v_address text;
  v_price numeric;
  v_notify boolean;
  change_id uuid;
  changed_at timestamptz;
BEGIN
  SELECT provider_id INTO pid FROM public.bookings WHERE id = p_booking;
  IF pid IS NULL OR public.blade_owns_provider(pid) IS NOT TRUE THEN
    RAISE EXCEPTION 'Rendez-vous introuvable' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('blade_pro_booking:' || pid::text, 0));
  SELECT * INTO original FROM public.bookings WHERE id = p_booking AND provider_id = pid FOR UPDATE;
  IF NOT FOUND OR public.blade_owns_provider(pid) IS NOT TRUE THEN
    RAISE EXCEPTION 'Rendez-vous introuvable' USING ERRCODE = '42501';
  END IF;
  IF original.status NOT IN ('pending', 'confirmed') THEN
    RAISE EXCEPTION 'Ce rendez-vous ne peut plus être modifié' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.services WHERE id = p_service AND provider_id = pid
    AND (is_active OR id = original.service_id) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Prestation introuvable' USING ERRCODE = '22023';
  END IF;

  today := (clock_timestamp() AT TIME ZONE 'Europe/Paris')::date;
  moved := (p_date, p_time) IS DISTINCT FROM (original.appointment_date, original.appointment_time);
  IF moved THEN
    IF p_date IS NULL OR p_date < today OR p_date > today + 366 THEN
      RAISE EXCEPTION 'Choisis une date dans les 12 prochains mois' USING ERRCODE = '22023';
    END IF;
    IF p_time IS NULL OR extract(minute FROM p_time) NOT IN (0, 30) OR extract(second FROM p_time) <> 0 OR p_time >= time '24:00' THEN
      RAISE EXCEPTION 'Heure invalide : par demi-heure (09:00, 09:30…)' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT FROM public.bookings WHERE provider_id = pid AND id <> p_booking
               AND appointment_date = p_date AND appointment_time = p_time AND status IN ('pending', 'confirmed')) THEN
      RAISE EXCEPTION 'Ce créneau est déjà pris' USING ERRCODE = '22023';
    END IF;
  END IF;
  appointment := (p_date + p_time) AT TIME ZONE 'Europe/Paris';
  IF moved AND (appointment <= clock_timestamp() OR appointment AT TIME ZONE 'Europe/Paris' <> p_date + p_time) THEN
    RAISE EXCEPTION 'Choisis un créneau valide à venir' USING ERRCODE = '22023';
  END IF;
  IF p_duration IS NULL OR p_duration NOT BETWEEN 5 AND 600 THEN
    RAISE EXCEPTION 'Choisis une durée de 5 à 600 minutes' USING ERRCODE = '22023';
  END IF;
  IF p_price IS NULL OR p_price NOT BETWEEN 0 AND 10000 THEN
    RAISE EXCEPTION 'Choisis un prix de 0 à 10 000 €' USING ERRCODE = '22023';
  END IF;
  v_price := round(p_price, 2);

  -- Préserve les données historiques inchangées.
  v_name := CASE WHEN p_name = original.client_name THEN p_name ELSE trim(p_name) END;
  v_phone := CASE WHEN p_phone = original.client_phone THEN p_phone ELSE trim(p_phone) END;
  v_address := CASE WHEN p_address = original.client_address THEN p_address ELSE nullif(trim(p_address), '') END;
  IF v_name IS DISTINCT FROM original.client_name AND
     (v_name IS NULL OR length(v_name) NOT BETWEEN 2 AND 80 OR v_name ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'Nom invalide (2 à 80 caractères)' USING ERRCODE = '22023';
  END IF;
  IF v_phone IS DISTINCT FROM original.client_phone AND
     (v_phone IS NULL OR length(v_phone) NOT BETWEEN 6 AND 30 OR v_phone !~ '^[0-9 +.()-]+$') THEN
    RAISE EXCEPTION 'Téléphone invalide' USING ERRCODE = '22023';
  END IF;
  IF v_address IS DISTINCT FROM original.client_address AND v_address IS NOT NULL
     AND (length(v_address) > 300 OR v_address ~ '[[:cntrl:]]') THEN
    RAISE EXCEPTION 'Adresse trop longue (300 caractères au maximum)' USING ERRCODE = '22023';
  END IF;

  -- Même repli que blade_public_busy pour les anciens rendez-vous.
  previous_duration := coalesce(original.blade_duration_minutes,
    (SELECT nullif(duration_minutes, 0) FROM public.services WHERE id = original.service_id AND provider_id = pid), 30);
  v_notify := moved OR (p_service, p_duration, v_price, v_address) IS DISTINCT FROM
    (original.service_id, previous_duration, original.total_price, original.client_address);
  IF NOT v_notify AND (v_name, v_phone) IS NOT DISTINCT FROM (original.client_name, original.client_phone) THEN
    RETURN jsonb_build_object('change_id', NULL, 'notify', false);
  END IF;
  v_notify := v_notify AND appointment > clock_timestamp();
  IF (SELECT count(*) FROM public.blade_booking_changes
      WHERE booking_id = p_booking AND created_at > clock_timestamp() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION 'Trop de modifications en 24 h (10 au maximum)' USING ERRCODE = '22023';
  END IF;

  UPDATE public.bookings SET service_id = p_service, appointment_date = p_date, appointment_time = p_time,
    blade_duration_minutes = p_duration, total_price = v_price, client_name = v_name, client_phone = v_phone,
    client_address = v_address,
    -- Les statistiques recalculent alors la ville depuis la nouvelle adresse.
    city_normalized = CASE WHEN v_address IS NOT DISTINCT FROM original.client_address THEN city_normalized END,
    blade_reminder_sent_at = CASE WHEN NOT moved THEN blade_reminder_sent_at END,
    reminder_day_sent_at = CASE WHEN NOT moved THEN reminder_day_sent_at END,
    reminder_2h_sent_at = CASE WHEN NOT moved THEN reminder_2h_sent_at END
    WHERE id = p_booking AND provider_id = pid;
  IF moved OR v_address IS DISTINCT FROM original.client_address THEN
    -- Un trajet même annulé reste consultable par son lien.
    DELETE FROM public.blade_trips WHERE booking_id = p_booking AND provider_id = pid;
  END IF;
  -- Ordre strict, y compris pour deux éditions dans la même transaction.
  SELECT greatest(clock_timestamp(), max(created_at) + interval '1 microsecond') INTO changed_at
    FROM public.blade_booking_changes WHERE booking_id = p_booking;
  INSERT INTO public.blade_booking_changes(booking_id, provider_id, changed_by, old_date, old_time,
    old_service_id, old_duration, old_price, created_at, notify)
    VALUES (p_booking, pid, auth.uid(), original.appointment_date, original.appointment_time,
      original.service_id, previous_duration, original.total_price, changed_at, v_notify)
    RETURNING id INTO change_id;
  RETURN jsonb_build_object('change_id', change_id, 'notify', v_notify);
END
$modifier$;
REVOKE ALL ON FUNCTION public.blade_pro_update_booking(uuid,uuid,date,time,integer,numeric,text,text,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_pro_update_booking(uuid,uuid,date,time,integer,numeric,text,text,text) TO authenticated;

CREATE FUNCTION public.blade_claim_booking_change(p_change uuid, p_sender uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $envoi$
DECLARE result jsonb; booking_version timestamptz;
BEGIN
  -- Même verrou de ligne que la modification, puis relecture du dernier changement.
  SELECT b.updated_at INTO booking_version FROM public.bookings b
    JOIN public.blade_booking_changes c ON c.booking_id = b.id
    WHERE c.id = p_change AND c.changed_by = p_sender FOR UPDATE OF b;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.blade_booking_changes c SET notified_at = clock_timestamp()
    FROM public.bookings b JOIN public.blade_providers p ON p.id = b.provider_id
    WHERE c.id = p_change AND c.notify AND c.notified_at IS NULL
      AND c.booking_id = b.id AND c.provider_id = b.provider_id
      AND p.user_id = p_sender AND p.status = 'active' AND b.status IN ('pending', 'confirmed')
      AND (b.appointment_date + b.appointment_time) AT TIME ZONE 'Europe/Paris' > clock_timestamp()
      AND NOT EXISTS (SELECT FROM public.blade_booking_changes newer
        WHERE newer.booking_id = c.booking_id AND newer.created_at > c.created_at)
    RETURNING jsonb_build_object('booking_id', c.booking_id, 'old_date', c.old_date, 'old_time', c.old_time,
      'booking_version', booking_version)
    INTO result;
  RETURN result;
END
$envoi$;
REVOKE ALL ON FUNCTION public.blade_claim_booking_change(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.blade_claim_booking_change(uuid,uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
