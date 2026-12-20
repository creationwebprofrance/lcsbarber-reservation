# Musiques de galerie

Utilise uniquement une piste sous licence libre autorisant l’usage commercial, la synchronisation avec les médias des prestataires et la mise à disposition du MP3 sur ce site. Vérifie les conditions de chaque piste, y compris sur Pixabay Music. Conserve la preuve de licence et respecte les obligations de crédit.

1. Choisis un identifiant unique de 1 à 40 caractères (lettres minuscules non accentuées, chiffres et tirets). Ne réutilise jamais l’identifiant d’une autre piste.
2. Place le fichier dans `public/music/<id>.mp3`.
3. Ajoute dans `MUSIC_LIBRARY` de `src/blade/music-library.ts` une entrée avec les cinq champs renseignés, par exemple pour une œuvre sous CC0 vérifiée :

```ts
{ id: 'exemple', title: 'Titre', artist: 'Artiste', license: 'CC0 1.0', file: '/music/exemple.mp3' }
```

Le sélecteur apparaît dès qu’une piste est déclarée. Un identifiant retiré du manifeste reste sans effet à la lecture.


## Pistes présentes

Sept morceaux de Kevin MacLeod (incompetech.com), licence Creative Commons Attribution 4.0
(https://creativecommons.org/licenses/by/4.0/) : Wepa, Chillin Hard, Slow Jam, Laser Groove,
Funky Chunk, Disco Lounge, Got Funk. Téléchargés le 19 décembre 2026 depuis incompetech.com.
Modification : coupés à la première minute, sans réencodage. Crédit affiché sous chaque vidéo
qui utilise une piste, au format « Titre Kevin MacLeod (incompetech.com) ».
