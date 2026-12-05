# Guide de déploiement — Cloud Browser

## Déploiement avec Docker Compose

1. Configurez votre fichier `.env` à la racine du projet à partir de `.env.example`.
2. Lancez la construction et le démarrage :

```bash
docker compose -f infrastructure/docker/docker-compose.yml up -d --build
```

3. Le reverse proxy Nginx écoute sur le port `80` (à associer à Certbot/TLS ou Cloudflare/Traefik pour HTTPS et WSS en production).

## Mode conteneur Chromium + noVNC isolé par utilisateur

Pour déployer un conteneur Chromium + Xvfb + x11vnc + noVNC dédié par utilisateur :

```bash
docker build -f infrastructure/docker/Dockerfile.chromium-novnc -t cloud-browser-novnc .
docker run -d \
  --name cb-user-123 \
  --cpus="1.5" \
  --memory="1536m" \
  --shm-size="1g" \
  -v /srv/browser-data/USER_ID/chromium-profile:/browser-profile \
  -v /srv/browser-data/USER_ID/downloads:/downloads \
  cloud-browser-novnc
```

## Limites de l’offre gratuite (important)

- **Supabase Free Tier** : 500 Mo de base PostgreSQL, 50 000 utilisateurs actifs mensuels, mise en pause possible après 7 jours d’inactivité en environnement gratuit.
- **Serveur hôte Chromium** : Chaque instance Chromium active consomme environ 250 Mo à 800 Mo de RAM selon les onglets ouverts. Pour héberger de nombreux utilisateurs simultanés en production, un VPS ou cluster doté de suffisamment de RAM/CPU est nécessaire (un hébergement serverless standard sans état ne permet pas de maintenir Chromium actif en continu).
