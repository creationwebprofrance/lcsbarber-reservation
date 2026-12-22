# Suppression définitive d’un prestataire

Avant toute installation, exécuter `test.sql` sur une copie isolée du schéma initial. Il inclut la migration et son retour arrière dans une transaction annulée. Le contrôle préalable de chaque fichier `01_*` doit renvoyer zéro ligne au moment correspondant. Les empreintes viennent du schéma fourni et des corps SQL en LF. Vérifier tout écart. Après validation et accord, l’ordre est SQL, `blade-admin`, interface.

La suppression verrouille le prestataire, recalcule les droits, l’abonnement et les dépendances, puis efface ses données et sa connexion en une transaction. Vérifier aussi l’état réel dans Stripe avant suppression si la dernière synchronisation est incertaine. Les rendez-vous à venir sont comptés à l’heure de Paris. Les clients ne reçoivent aucun message.

Les écritures sur les offres, réponses, véhicules, imports, affectations historiques et `booking_requests` attendent la fin de la transaction pour protéger les liens sans FK. La RPC limite à cinq secondes l’attente de chaque verrou.

- Les conversations impliquant le prestataire disparaissent avec les messages et lectures des deux participants. Les références tierces facultatives sont détachées. Les liens obligatoires entre propriétaires bloquent la suppression.
- Les offres et réponses appartiennent à `auth.users.id` selon `src/blade/chat.tsx` et leurs règles RLS. Une réponse tierce sur une offre empêche son effacement en cascade. Les anciennes affectations du prestataire sont retirées de `blade_legacy_assignment_backup`. Seul `previous_provider_id` est vidé sur une affectation tierce.
- `slot_requests` et `booking_requests` sont des demandes client historiques sans prestataire attribué. Elles restent en place, avec détachement de `booking_requests.user_id` uniquement. `slot_requests.user_id` est obligatoire et sans FK. Aucun effacement par rapprochement d’e-mail. Les demandes `pending_bookings` et avis `reviews` dépendent respectivement du service et du rendez-vous.
- `vehicles.owner_id` désigne la connexion. Les trajets de ces véhicules sont supprimés avant les véhicules pour éviter de les laisser sans propriétaire. Les trajets déjà sans véhicule restent en place.

L’Edge Function purge le dossier UUID du prestataire dans `blade-provider-media` et `blade-works` après validation SQL. Reprendre les purges en attente (`files_purged_at` vide) avec `purge_files` avant de retirer l’interface et la fonction. Le rollback retire les RPC et archive le journal sous RLS. Il ne restaure aucun compte ou fichier effacé.

Sur la copie isolée, vérifier aussi la suppression d’une connexion propriétaire d’objets Storage. Les FK hors `public` ne figurent pas dans le relevé. Vérifier qu’un ancien jeton ne peut pas recréer une fiche via `blade_register_provider` après disparition de la connexion. Les objets Wallet externes et les fichiers du bucket `vehicle-documents` restent hors de cette purge.

Test exécuté le 2026-12-22 dans une transaction annulée : tout OK, compteurs de la base identiques avant et après. Aucune FK de `storage` ne pointe vers `auth.users`. Aperçu (annulé) sur les 15 prestataires : 14 supprimables, le superadmin protégé. Migration appliquée le 2026-12-22 : `20261222120000_blade_suppression_prestataire`.
