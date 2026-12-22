# Lien de profil lisible et aperçu de partage

`/blade/profil/lcs-barber` remplace l'identifiant ; les anciens liens et les anciens noms continuent de marcher. Chaque prestataire reçoit un nom court unique à la création ou au changement de nom (doublon : `-2`, `-3`).

L'aperçu (nom, ville, logo) vient de `public/apercu-profil.php`, réservé par `.htaccess` aux robots de messageries. Il lit `blade_profile_link` avec la clé publique du site.

**Ordre : le SQL d'abord, puis le push.** Sans le SQL, seuls les liens avec identifiant marchent. Retour arrière : revenir sur le commit du site, puis le rollback SQL.

Test : `01_lien_profil.sql` sans COMMIT, `test_corps.sql`, le rollback sans BEGIN/COMMIT, puis ROLLBACK.
