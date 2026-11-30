-- Retour arrière de 01_agenda_pro.sql.
-- NE SUPPRIME RIEN : les 4 fonctions sont renommées <nom>_retire et EXECUTE leur est retiré
-- (PUBLIC, anon, authenticated, service_role). Les données qu'elles ont écrites (calendar_settings,
-- date_overrides, blade_provider_hours, blade_provider_date_overrides, bookings, clients) restent en
-- place : ce sont des données ordinaires que blade-booking et l'espace pro lisent déjà.
-- Les lignes is_available = false de calendar_settings ne sont jamais effacées par blade_agenda_save_week.
-- À lancer APRÈS avoir retiré du site le front /blade/pro/agenda (sinon ses appels échouent).
-- Pour remettre en service : renommer dans l'autre sens et rendre EXECUTE à authenticated et service_role.
--
-- Contrôle préalable : doit renvoyer 0 ligne.
--   SELECT 'absente : ' || f FROM unnest(ARRAY['public.blade_agenda_hours(date,date)','public.blade_agenda_set_day(date,jsonb)',
--     'public.blade_agenda_save_week(jsonb)','public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)']) f
--   WHERE to_regprocedure(f) IS NULL
--   UNION ALL
--   SELECT 'deja retiree : ' || n FROM unnest(ARRAY['blade_agenda_hours_retire','blade_agenda_set_day_retire',
--     'blade_agenda_save_week_retire','blade_pro_create_booking_retire']) n
--   WHERE EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = n);

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $g$
BEGIN
  IF to_regprocedure('public.blade_agenda_hours(date,date)') IS NULL
     OR to_regprocedure('public.blade_agenda_set_day(date,jsonb)') IS NULL
     OR to_regprocedure('public.blade_agenda_save_week(jsonb)') IS NULL
     OR to_regprocedure('public.blade_pro_create_booking(uuid,date,time,text,text,text,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Fonctions agenda absentes : rien à retirer';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
             AND proname IN ('blade_agenda_hours_retire','blade_agenda_set_day_retire','blade_agenda_save_week_retire','blade_pro_create_booking_retire')) THEN
    RAISE EXCEPTION 'Des fonctions agenda _retire existent déjà';
  END IF;
END $g$;

REVOKE ALL ON FUNCTION public.blade_agenda_hours(date, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.blade_agenda_set_day(date, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.blade_agenda_save_week(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.blade_pro_create_booking(uuid, date, time, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

ALTER FUNCTION public.blade_agenda_hours(date, date) RENAME TO blade_agenda_hours_retire;
ALTER FUNCTION public.blade_agenda_set_day(date, jsonb) RENAME TO blade_agenda_set_day_retire;
ALTER FUNCTION public.blade_agenda_save_week(jsonb) RENAME TO blade_agenda_save_week_retire;
ALTER FUNCTION public.blade_pro_create_booking(uuid, date, time, text, text, text, text, text) RENAME TO blade_pro_create_booking_retire;

COMMIT;
