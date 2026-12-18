-- Après retour à l'ancien front et aux anciennes fonctions Edge.
-- Les préférences, réservations et dates de notification restent récupérables sous les noms *_retire.
-- Ne pas réinitialiser les compteurs lors d'un redéploiement le même jour.
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $guard$
BEGIN
  IF md5(replace(pg_get_functiondef('public.blade_media_exists(uuid,text)'::regprocedure), chr(13), '')) <> '54e7fddcc0176777587cb4b0c913ec40' THEN
    RAISE EXCEPTION 'Définition inattendue de blade_media_exists';
  END IF;
END
$guard$;

-- Rétablir le contrôle de profil de 20261216120000_blade_video_likes_commentaires.
CREATE OR REPLACE FUNCTION public.blade_media_exists(p_provider uuid, p_path text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.blade_providers p JOIN public.blade_provider_pages pg ON pg.provider_id = p.id
                 WHERE p.id = p_provider AND p.status = 'active' AND public.blade_provider_visible(p.id) AND p_path = ANY (pg.gallery_paths));
$$;
REVOKE ALL ON FUNCTION public.blade_media_exists(uuid, text) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.blade_public_videos(), public.blade_media_emails(boolean),
  public.blade_reserve_email_quota(integer,boolean,text), public.blade_claim_media_comment(uuid,uuid),
  public.blade_claim_media_digests() FROM PUBLIC, anon, authenticated, service_role;
DROP FUNCTION public.blade_public_videos(), public.blade_media_emails(boolean),
  public.blade_claim_media_comment(uuid,uuid), public.blade_claim_media_digests();
DROP FUNCTION public.blade_reserve_email_quota(integer,boolean,text);
ALTER TABLE public.blade_media_comments RENAME COLUMN notified_at TO notified_at_retire;
ALTER TABLE public.blade_media_preferences RENAME TO blade_media_preferences_retire;
ALTER TABLE public.blade_email_quota RENAME TO blade_email_quota_retire;
COMMIT;
