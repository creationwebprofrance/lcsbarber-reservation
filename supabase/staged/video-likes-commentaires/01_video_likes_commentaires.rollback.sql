-- Retour arrière : coupe l'accès aux fonctions et renomme les tables (aucune donnée effacée).
BEGIN;
REVOKE ALL ON FUNCTION public.blade_media_social(uuid, text), public.blade_media_like(uuid, text, boolean),
  public.blade_media_comment(uuid, text, text), public.blade_media_comment_delete(uuid) FROM PUBLIC, anon, authenticated;
ALTER TABLE IF EXISTS public.blade_media_likes RENAME TO blade_media_likes_retire;
ALTER TABLE IF EXISTS public.blade_media_comments RENAME TO blade_media_comments_retire;
ALTER INDEX IF EXISTS public.blade_media_comments_media_idx RENAME TO blade_media_comments_media_idx_retire;
ALTER INDEX IF EXISTS public.blade_media_comments_user_idx RENAME TO blade_media_comments_user_idx_retire;
COMMIT;
