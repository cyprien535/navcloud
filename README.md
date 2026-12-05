# Cloud Browser

Plateforme de navigateur web cloud privée, persistante et multi-appareils construite exclusivement avec des technologies open source et gratuites.

## Fonctionnement du produit

Chaque utilisateur dispose d’un compte personnel relié à **un unique profil Chromium** persistant côté serveur (`/browser-data/<USER_ID>/`). Les onglets ouverts, cookies, sessions authentifiées, favoris, historiques et téléchargements sont conservés entre les connexions et accessibles depuis ordinateur, tablette ou smartphone avec reprise et transfert du contrôle en direct.

## Technologies utilisées

- **Frontend** : React 19, TypeScript, Tailwind CSS v4, composants shadcn/ui, Lucide Icons
- **Backend** : Node.js, Express, WebSocket (`ws`), Playwright + Chromium (CDP Screencast)
- **Base de données & Auth** : Supabase (PostgreSQL, Supabase Auth, Row Level Security)
- **Infrastructure** : Docker, Docker Compose, Nginx, Xvfb + x11vnc + noVNC

## Prérequis & Installation rapide

1. Copier `.env.example` vers `.env` et renseigner `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` et `BACKUP_ENCRYPTION_KEY`.
2. Exécuter `database/migrations/001_initial_schema.sql` puis `database/policies/rls_policies.sql` dans votre projet Supabase.
3. Installer et démarrer :

```bash
npm install
npm run dev
```

## Démarrage des navigateurs, sauvegarde et restauration

- Le `BrowserManager` démarre automatiquement le contexte Chromium isolé de l’utilisateur à l’ouverture de l’onglet **Navigateur** et le maintient actif côté serveur jusqu’à un arrêt manuel.
- Depuis **Paramètres & Confidentialité**, l’utilisateur peut créer une sauvegarde chiffrée AES-256-GCM de son profil et la restaurer à tout moment avec contrôle SHA-256.

## Tests automatisés

```bash
npm test
```

## Documentation détaillée

- [Architecture technique](docs/ARCHITECTURE.md)
- [Guide d’installation](docs/INSTALLATION.md)
- [Sécurité et protection réseau](docs/SECURITY.md)
- [Déploiement et limites gratuites](docs/DEPLOYMENT.md)
