# Musiques de galerie

Utilise uniquement une piste sous licence libre autorisant l’usage commercial, la synchronisation avec les médias des prestataires et la mise à disposition du MP3 sur ce site. Vérifie les conditions de chaque piste, y compris sur Pixabay Music. Conserve la preuve de licence et respecte les obligations de crédit.

1. Choisis un identifiant unique de 1 à 40 caractères (lettres minuscules non accentuées, chiffres et tirets). Ne réutilise jamais l’identifiant d’une autre piste.
2. Place le fichier dans `public/music/<id>.mp3`.
3. Ajoute dans `MUSIC_LIBRARY` de `src/blade/music-library.ts` une entrée avec les cinq champs renseignés, par exemple pour une œuvre sous CC0 vérifiée :

```ts
{ id: 'exemple', title: 'Titre', artist: 'Artiste', license: 'CC0 1.0', file: '/music/exemple.mp3' }
```

Le sélecteur apparaît dès qu’une piste est déclarée. Un identifiant retiré du manifeste reste sans effet à la lecture.

