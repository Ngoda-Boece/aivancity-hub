# Aivancity Hub

Le portail étudiant d'Aivancity : planning, assistants IA, réservation de salles, stages, vie étudiante et AI Points, réunis sur une seule page.

> Projet étudiant non officiel, né au hackathon Aivancity 2025.
>
> Lancé avec [Assim Ben Ahmed](https://github.com/assim-ben-ahmed) ([dépôt d'origine](https://github.com/assim-ben-ahmed/AivanvityHub)), puis refondu par [Ngoda Boece](https://github.com/Ngoda-Boece).

**En ligne (bêta fermée)** : https://aivancity-hub.ngodaboece237.workers.dev — inscription sur code d'invitation.

## Fonctionnalités

| Espace | Ce qu'on y trouve |
|---|---|
| **Aujourd'hui** | Prochain cours avec compte à rebours, journée en frise, tâches perso, échéances, AI Points, événements, raccourcis |
| **Planning** | Grille hebdomadaire (agenda en liste sur mobile), navigation par semaine, export `.ics` d'un cours |
| **Assistants** | 3 assistants (Boece pour la journée et le campus, Plume pour les e-mails, Révisions pour les cours) en streaming, conversations gardées sur le serveur, Markdown sécurisé |
| **Études** | Notes et moyenne pondérée /20, assiduité, simulateur de moyenne (« quelle note me faut-il ? »), minuteur Pomodoro, données réelles importées (intranet + Blackboard) |
| **Campus** | 17 salles avec filtre, réservation (avec détection des conflits), plan, services en ligne, contacts |
| **Carrière** | Recherche de stages et d'alternances (LinkedIn + Welcome to the Jungle, Indeed, HelloWork, APEC), offres sauvegardées |
| **Vie étudiante** | Événements, actions BDE, AI Points (solde, rang, classement, récompenses) |
| **Paramètres** | Langue FR/EN, thème clair/sombre/système, connexion d'agenda ICS, état des services, notifications push, installation de l'application |

On peut aussi utiliser la palette de commandes (`Ctrl K` ou `/`), le mode sombre, l'installation en PWA et un affichage complet sur mobile.

## Application mobile (PWA) et notifications

- Installable sur Android (Chrome : « Installer l'application ») et sur iPhone (Safari → Partager → « Sur l'écran d'accueil », iOS 16.4+ pour les notifications). L'interface fonctionne hors connexion grâce au service worker `frontend/sw.js` ; l'API n'est jamais mise en cache.
- Notifications Web Push (VAPID, chiffrement aes128gcm, sans dépendance : `backend/src/services/webpush.js`), envoyées par un cron Cloudflare toutes les 5 minutes :
  - rappel avant un cours (0, 5, 10, 15, 30 ou 60 min) ;
  - résumé du matin à 7 h ;
  - échéances la veille et 3 h avant ;
  - changement d'emploi du temps (source iCal en direct uniquement).
- Réglages dans Paramètres → Notifications ; le bouton « Envoyer un test » envoie une notification de test.

## Démarrage

```bash
cd backend
npm install
cp .env.example .env      # puis renseignez au moins MISTRAL_API_KEY
npm run dev               # http://localhost:3000
```

Sans aucune configuration, l'application marche déjà : on se connecte avec son adresse `prenom.nom@aivancity.education` et un mot de passe (le premier saisi devient celui du compte), et le planning, les notes et les événements affichent des **données de démonstration clairement étiquetées**. Chaque service s'active dès que sa variable est renseignée (voir `backend/.env.example`).

| Pour activer… | Variable(s) |
|---|---|
| Assistants IA | `GATEWAY_APP_KEY` + liaison `GATEWAY` (Workers) ou `GATEWAY_URL` (Node) ; repli `MISTRAL_API_KEY` avant le premier mot |
| Vrai planning | lien ICS ajouté par l'étudiant dans Paramètres, ou `SCHEDULE_ICS_URL` |
| SSO Microsoft + agenda Outlook + envoi d'e-mails | `MS_CLIENT_ID`, `MS_CLIENT_SECRET`, `MS_REDIRECT_URI` |
| Envoi direct des réservations | SSO Microsoft ou `SMTP_*` (sinon : brouillon pré-rempli dans la messagerie) |
| AI Points | `AIPOINTS_SHEET_CSV_URL` (Google Sheet publiée en CSV) |
| Événements / annonces réels | fichiers `events.json` / `announcements.json` dans `DATA_DIR` |
| Synchro Blackboard/Aimara (local) | `ENABLE_SCRAPING=true` + Playwright |
| Notifications push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` |
| Destinataire des réservations de salle | `BOOKING_RECIPIENT` (vide : brouillon sans destinataire) |
| Bêta fermée | `INVITE_CODES`, `ALLOWED_EMAILS` |
| Confirmation des nouveaux comptes par e-mail | `REQUIRE_EMAIL_VERIFICATION=true` (exige `SMTP_*` et `PUBLIC_URL`) |

### Format de `data/events.json`

```json
[
  { "id": "afterwork-nov", "title": "Afterwork BDE", "start": "2026-11-14T17:30:00Z", "end": "2026-11-14T20:00:00Z",
    "location": "117 · Aurora", "description": "Quiz IA et pizzas", "tag": "bde" }
]
```

`tag` peut valoir `bde`, `career`, `tech` ou `talk`. `announcements.json` contient une liste d'objets `{ id, title: {fr, en}, body: {fr, en} }`.

## Déploiement sur Cloudflare Workers (gratuit)

L'application tourne sur Cloudflare Workers avec la même application Express, via `nodejs_compat` (`backend/src/worker.mjs`). Le frontend est servi en fichiers statiques et les données sont dans D1 (table `kv`, migrations dans `backend/migrations/`). Les assistants passent par le Worker ai-gateway (liaison de service `GATEWAY`).

Depuis `backend/` :

```bash
npx wrangler d1 create aivancity-hub      # reporter l'id dans wrangler.toml
npm run secrets -- --out <dossier privé>  # génère JWT_SECRET, clés VAPID, code d'invitation, clé ai-gateway (sans les afficher)
npm run deploy
```

Le code d'invitation est écrit dans `<dossier privé>/code-invitation.txt`. Ce dossier reste hors du dépôt.

Import des données réelles d'un étudiant, à partir d'un fichier préparé hors dépôt :

```bash
npm run import -- --email <adresse> --file <données.json> --ics <export.ics> --remote
```

Le fichier JSON contient les clés `courses`, `grades`, `attendance`, `deadlines` et `documents`.

## Docker

```bash
docker build -t aivancity-hub .
docker run -p 8080:8080 -e JWT_SECRET=... -e MISTRAL_API_KEY=... -v hub-data:/data aivancity-hub
```

## Tests

```bash
cd backend && npm test
```

Les tests (lancés aussi par GitHub Actions, avec Node 22) couvrent : le parseur CSV, le parseur ICS (fuseaux horaires, récurrences, exceptions), la correspondance des noms pour les AI Points, la protection SSRF, le nettoyage de l'historique du chat, le rendu Markdown anti-XSS, et le parcours API (connexion, CSRF, streaming du chat, réservations, en-têtes de sécurité). Ils couvrent aussi l'inscription sur invitation, la révocation de session à la déconnexion, la vérification du tenant Microsoft, le repli du gateway avant le premier mot, le chiffrement Web Push (déchiffrement côté navigateur simulé) et la planification des notifications. Un faux serveur Mistral est utilisé pour le streaming.

`test/workers.test.js` exécute le vrai SQL de la version Cloudflare sur une base SQLite en mémoire (`node:sqlite`, Node 22.5 ou plus ; sinon ces tests sont sautés) : écritures simultanées de plusieurs instances, tâche planifiée, effacement d'un compte.

## Architecture

```
backend/
  src/
    index.js            démarrage + arrêt propre
    app.js              assemblage Express (API + frontend statique, même origine)
    config.js           lecture et validation de l'environnement
    middleware/         en-têtes de sécurité/CSP, CSRF, session, erreurs
    routes/             auth, me, data (planning, dashboard, campus, points), chat, bookings, jobs, sync
    services/           sessions, store JSON, mistral (SSE), microsoft (OAuth+Graph), mail,
                        schedule (ICS + anti-SSRF), aipoints, jobs, scraper/ (local)
    lib/                csv, ics, cache TTL, rate limit, validation, texte
    data/               prompts des assistants, salles/contacts/liens, données de démo
  test/                 node:test (aucune dépendance de test)
frontend/
  index.html            squelette (aucun script inline, compatible CSP stricte)
  css/                  tokens → base → layout → components → views
  js/
    main.js             shell, navigation, démarrage
    core/               dom (templating auto-échappé), api, router, i18n, state, format, markdown, theme, session, icons
    components/         modal, toast, palette, éléments partagés
    views/              une vue par page
    i18n/               fr.js, en.js
```

## Sécurité

- La connexion passe soit par le SSO Microsoft (OAuth 2.0 + PKCE), soit par un compte Hub : adresse `prenom.nom@aivancity.education` + mot de passe. Le premier mot de passe saisi pour une adresse crée le compte ; il se change dans Paramètres (ce qui déconnecte les autres appareils). Seule une empreinte scrypt salée est stockée (`DATA_DIR/accounts.json`), jamais le mot de passe. 5 échecs bloquent 15 minutes l'endroit d'où ils viennent (adresse IP ou appareil), pas l'étudiant ; 50 échecs au total bloquent l'adresse pour les appareils inconnus. L'administrateur (`ACCOUNT_NOTIFY_EMAIL`) reçoit un avis à chaque création de compte ; si une adresse a été réservée par quelqu'un d'autre : `npm run effacer` (voir plus bas).
- La session est stockée dans un cookie `HttpOnly` + `SameSite=Lax`. Chaque requête qui modifie des données doit porter un en-tête anti-CSRF.
- La CSP est stricte (`script-src 'self'`). Le frontend utilise des templates qui échappent automatiquement le contenu, et le Markdown des IA est rendu sans aucun HTML actif.
- Le chat est soumis à une limite de débit (15/min, 300/jour par utilisateur), son historique est validé côté serveur et les rôles `system` envoyés par le client sont rejetés.
- Les liens ICS fournis par les étudiants sont protégés contre le SSRF : HTTPS uniquement, adresses privées refusées, redirections vérifiées, taille limitée.
- Les certificats TLS sont toujours vérifiés.

## Sécurité de la bêta

- L'inscription se fait seulement avec un code d'invitation (`INVITE_CODES`) ou une adresse listée (`ALLOWED_EMAILS`). Sans l'un ni l'autre, les inscriptions sont fermées en production.
- La session est révoquée à la déconnexion.
- La connexion Microsoft n'accepte que le GUID du tenant de l'école (`MS_TENANT_ID`). L'id_token est vérifié (`tid`, `iss`, `aud`) et l'identité est le userPrincipalName.
- La synchronisation Blackboard est réservée aux adresses de `ADMIN_EMAILS`.
- Les abonnements push ne sont acceptés que vers les services de push connus (Google, Mozilla, Apple, Microsoft).
- Les limites de débit et le verrouillage après des échecs de connexion utilisent des compteurs partagés dans D1 (table `counters`, incrément atomique) : ils tiennent même quand Cloudflare lance plusieurs instances du Worker.
- Sur Workers, les e-mails partent par `worker-mailer` (nodemailer n'y fonctionne pas) ; `npm audit` : 0 vulnérabilité (30/11/2026).

## Sauvegardes

- Copie quotidienne dans D1 (table `kv_backup`, 7 jours, cron à 03:00 UTC).
- Time Travel de D1 : `npx wrangler d1 time-travel restore aivancity-hub --timestamp <ISO>`.
- Export hors ligne : `npm run backup` (dossier `BACKUP_DIR`, 30 sauvegardes gardées).
- Essai de restauration sans risque : `npm run restore:test`.
- Restauration d'un jour : `npm run restore -- --day AAAA-MM-JJ --remote --yes`.

## Effacer un étudiant

```bash
cd backend
npm run effacer -- --email <adresse> --remote         # montre ce qui serait effacé
npm run effacer -- --email <adresse> --remote --yes   # efface, sans retour possible
```

Le script dépose une demande dans D1 ; la tâche planifiée du Worker l'exécute dans les 5 minutes (`services/erase.js`) : compte, tâches, révisions, conversations, documents, messages et photos, partages, mesure d'usage, copies quotidiennes. Les exports hors ligne de `npm run backup` et l'historique Time Travel ne sont pas touchés : restaurer une copie antérieure ferait revenir le compte.

## Dépannage

| Symptôme | Cause probable et remède |
|---|---|
| « Enregistrement impossible pour le moment » (503 `not_saved`) | L'écriture dans D1 a échoué. Voir `npx wrangler tail`, lignes `[store] persist failed`, et l'état de Cloudflare. |
| « Ce compte vient d'être modifié ailleurs » (409 `conflict`) | Deux instances ont changé le mot de passe en même temps : la première écriture est gardée. Réessayer. |
| Aucune notification | `npx wrangler tail`, lignes `[cron]` et `[notify] student skipped`. Vérifier `VAPID_*` (`npx wrangler secret list` montre les noms). |
| Pas de copie du jour | La copie est retentée chaque heure à partir de 03:00 UTC ; chercher `[cron] sauvegarde` dans les journaux. |
| « Mot de passe oublié ? » absent | `SMTP_HOST`, `SMTP_USER` ou `SMTP_PASS` manque. |
| Plus aucun nouveau compte | `REQUIRE_EMAIL_VERIFICATION=true` sans SMTP, ou ni `INVITE_CODES` ni `ALLOWED_EMAILS`. |
| Demande de salle sans destinataire | `BOOKING_RECIPIENT` est vide. |

## Licence

MIT
