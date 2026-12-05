# Guide d’installation — Cloud Browser

## Prérequis

- Node.js 20 ou 22+
- Un projet Supabase gratuit (PostgreSQL + Auth)
- Docker & Docker Compose (optionnel, recommandé pour la production isolée)

## 1. Installation des dépendances

```bash
npm install
npx playwright install chromium
```

## 2. Configuration Supabase

1. Créez un projet sur [Supabase](https://supabase.com).
2. Ouvrez **SQL Editor** et exécutez dans l’ordre :
   - `database/migrations/001_initial_schema.sql`
   - `database/policies/rls_policies.sql`
3. Dans **Authentication → URL Configuration**, ajoutez votre URL locale (`http://localhost:3000`) et votre URL de production dans *Redirect URLs*.

## 3. Variables d’environnement

Copiez `.env.example` vers `.env` et renseignez :

- `VITE_SUPABASE_URL` : URL de votre projet Supabase
- `VITE_SUPABASE_ANON_KEY` : clé publique `anon` Supabase
- `SUPABASE_SERVICE_ROLE_KEY` : clé privée `service_role` (utilisée uniquement côté serveur pour la suppression définitive de `auth.users`)
- `BACKUP_ENCRYPTION_KEY` : chaîne hexadécimale aléatoire de 64 caractères (`openssl rand -hex 32`)
- `BROWSER_DATA_DIR` : répertoire persistant des profils (par défaut `./browser-data`)

## 4. Démarrage en développement

```bash
npm run dev
```

L’application est accessible sur `http://localhost:3000`.
