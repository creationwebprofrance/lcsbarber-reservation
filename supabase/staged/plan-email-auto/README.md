# E-mail automatique de plan offert

Toutes les 2 minutes, le cron `blade-plan-notices` compare l'offre en cours (`blade_subscriptions.comp_plan`, `comp_until`) à la dernière annoncée (`blade_plan_notices`). S'il y a un écart, il appelle `blade-daily` avec `{"job":"plan_notices"}`, qui envoie et enregistre. Une offre arrivée à sa date de fin est annoncée aussi. Échec : nouvel essai après une heure. Le superadmin et les comptes sans e-mail sont ignorés. Les changements payés restent gérés par `blade-subscription`.

**Ordre obligatoire : `blade-daily` d'abord, puis le SQL** (une ancienne version ignorerait `job` et lancerait toute la tâche quotidienne). Retour arrière : le rollback SQL d'abord.

Test : `01_plan_email_auto.sql` sans COMMIT, `test_corps.sql`, le rollback sans BEGIN/COMMIT, puis ROLLBACK.
