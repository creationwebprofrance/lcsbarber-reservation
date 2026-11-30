# Carte de fidélité BLADE dans Google Wallet

La fonction `blade-wallet` est déployée avec les autres, à chaque push sur `main`. Tant que les deux
secrets ci-dessous sont absents, elle répond `url: null` et le bouton « Ajouter à Google Wallet »
reste caché : rien ne change pour les clients.

## Ce que le propriétaire configure (une seule fois)

1. **Compte émetteur Google Wallet** (gratuit) : https://pay.google.com/business/console
   → « Google Wallet API » → créer le compte émetteur. Noter l'**ID d'émetteur** (une suite de chiffres).
2. **Projet Google Cloud** : https://console.cloud.google.com
   - créer un projet (par exemple « blade-wallet ») ;
   - « API et services » → activer **Google Wallet API** ;
   - « IAM et administration » → « Comptes de service » → créer un compte de service, sans rôle ;
   - sur ce compte : « Clés » → « Ajouter une clé » → JSON. Le fichier téléchargé est **secret** :
     ne l'envoie à personne, ne le mets ni dans le dépôt ni dans le chat.
3. **Relier les deux** : dans la console Google Pay & Wallet → « Utilisateurs » → inviter l'adresse
   du compte de service (`…@….iam.gserviceaccount.com`) avec le rôle **Développeur**.
4. **Secrets Supabase** (tableau de bord Supabase → Edge Functions → Secrets), saisis par le propriétaire :
   - `GOOGLE_WALLET_ISSUER_ID` = l'ID d'émetteur ;
   - `GOOGLE_WALLET_SERVICE_ACCOUNT` = le contenu complet du fichier JSON.
5. **Mode test, puis publication** : tant que Google n'a pas validé le compte, seuls les comptes Google
   ajoutés comme testeurs dans la console peuvent ajouter une carte. Pour ouvrir à tous les clients :
   console → « Google Wallet API » → demander l'accès en production. Google vérifie le rendu de la carte
   et demande le bouton officiel « Ajouter à Google Wallet » (voir ci-dessous).

## Ce que fait la fonction

- `google_save` (public) : à partir du code de la carte (lien au porteur), signe le lien
  `https://pay.google.com/gp/v/save/<JWT>` qui crée la classe du pro et l'objet de la carte.
- `google_sync` (prestataire connecté, propriétaire de la carte) : appelée par l'espace pro après chaque
  visite, dépense, récompense, correction ou annulation ; met à jour le solde et le texte des récompenses.
  Si le client n'a pas ajouté sa carte, Google répond 404 et rien ne se passe.
- `google_provider` : appelée après l'enregistrement du programme (par le pro) et après un changement de
  statut du pro (par le superadmin). Toutes ses cartes passent **ACTIVE**, **INACTIVE** (programme en pause)
  ou **EXPIRED** (pro suspendu ou en attente), et le nom du programme est mis à jour.
- `google_expire` {card_id} (pro propriétaire ou superadmin) : **demande d'effacement d'un client**. La carte
  passe EXPIRED dans son Wallet, son prénom est remplacé par « — » et elle reçoit la marque
  `accountId: erased` : `google_sync` et `google_provider` ne la touchent plus jamais, même si la carte
  reste dans la base. Il n'y a pas encore de bouton : l'appel se fait à la main (superadmin connecté).

## Reste à faire avant la demande de production

- Remplacer le bouton texte par le **bouton officiel** Google (« Add to Google Wallet » / « Ajouter à
  Google Wallet », fichiers SVG fournis par Google dans ses consignes de marque).
- Le logo de la carte est l'icône BLADE (`/blade/icon-512.png`) : les logos des pros sont dans un
  stockage privé, que Google ne peut pas lire.

Apple Wallet n'est pas géré : il faut un compte Apple Developer (99 $ par an).
