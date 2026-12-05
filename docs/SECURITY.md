# Sécurité & Confidentialité — Cloud Browser

## 1. Authentification & Isolation des données

- **Vérification JWT côté serveur** : Chaque requête `/api/*` et chaque connexion WebSocket `/ws/browser` vérifie le jeton Bearer auprès de Supabase (`supabase.auth.getUser(token)`). Aucun `user_id` transmis par le client n’est jamais utilisé pour autoriser un accès.
- **Row Level Security (RLS)** : Activée sur les 11 tables PostgreSQL (`auth.uid() = user_id`).
- **Absence d’espionnage administrateur** : Aucun écran, endpoint ou rôle ne permet à un administrateur de lire l’historique, les favoris ou les sessions d’un autre utilisateur.

## 2. Isolation système et fichiers

- Chaque utilisateur dispose d’un répertoire dédié `/browser-data/<USER_ID>/` avec permissions restreintes (`0700`).
- Toutes les opérations sur les fichiers passent par `resolveInsideUserDir()` qui normalise les chemins (`path.resolve`) et vérifie le préfixe strict `userRoot + path.sep` pour bloquer toute traversée de répertoire.
- Aucun port de débogage distant Chromium (`--remote-debugging-port`) n’est exposé publiquement.

## 3. Protection réseau (SSRF)

Avant toute navigation et via interception Playwright (`context.route`), le module `backend/common/ssrf.ts` :
- Autorise uniquement `http:` et `https:` (bloque `file:`, `javascript:`, `data:`, `chrome:`).
- Bloque les adresses de bouclage (`127.0.0.0/8`, `::1`, `localhost`), les réseaux privés RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), les endpoints de métadonnées cloud (`169.254.169.254`, `metadata.google.internal`) et les IPv6 locales (`fc00::/7`, `fe80::/10`).
- Effectue une résolution DNS préalable pour empêcher le DNS rebinding vers des adresses internes.
- Restreint les ports réseau aux ports web standards (`80`, `443`, `8080`, `8443`).

## 4. Chiffrement des sauvegardes

Les sauvegardes de profil (`*.cbk`) sont chiffrées en **AES-256-GCM** avec vérification d’intégrité **SHA-256**. La clé (`BACKUP_ENCRYPTION_KEY`) reste exclusivement côté serveur dans les variables d’environnement, séparée du stockage des archives.
