# Architecture — Cloud Browser

## Vue d’ensemble

Cloud Browser repose sur une architecture modulaire stricte séparant le client web, l’API REST/WebSocket, le gestionnaire d’instances Chromium (`BrowserManager`), le stockage persistant isolé par utilisateur et la base de données PostgreSQL/Auth Supabase.

```
UTILISATEUR (Desktop / Mobile / Tablette)
    │
    ▼  HTTPS + WSS (/ws/browser)
SERVEUR EXPRESS & WEBSOCKET (Node.js)
    ├── Auth & Vérification JWT Supabase (sans confiance client sur user_id)
    ├── Filtre SSRF (DNS + plages IP privées + ports)
    ├── Services REST (Historique, Favoris, Téléchargements, Appareils, Backups AES-256-GCM)
    └── BrowserManager (Singleton + Verrou process.lock)
            │
            ▼  1 contexte persistant / utilisateur
        CHROMIUM / PLAYWRIGHT
            ├── CDP Screencast (flux JPEG temps réel + souris/clavier/tactile)
            └── /browser-data/<USER_ID>/
                    ├── chromium-profile/ (cookies, localStorage, IndexedDB, sessions)
                    ├── downloads/
                    ├── backups/ (*.cbk chiffrés)
                    └── metadata/ (process.lock, tabs.json)
```

## Principes structurants

1. **Unicité du profil** : La table `browser_profiles` possède une contrainte `UNIQUE(user_id)`. Un compte ne peut ni créer un second profil ni accéder au profil d’un tiers.
2. **Verrou exclusif de processus** : Le `BrowserManager` maintient un mutex en mémoire et un fichier `metadata/process.lock` afin qu’aucun double processus Chromium n’écrive dans le même répertoire.
3. **Continuité multi-appareils** : Plusieurs appareils peuvent se connecter simultanément en WebSocket à la même session active. Un seul appareil détient le verrou d’entrée (`controllerDeviceId`) et le transfert de contrôle s’effectue en un clic.
4. **Mode production conteneurisé** : En plus du streaming CDP WebSocket natif, les Dockerfiles (`Dockerfile.app`, `Dockerfile.chromium-novnc`) permettent d’isoler chaque utilisateur dans un conteneur Xvfb + x11vnc + noVNC derrière Nginx.
