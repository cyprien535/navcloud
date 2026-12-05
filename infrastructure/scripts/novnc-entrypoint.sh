#!/usr/bin/env bash
set -euo pipefail

export DISPLAY="${DISPLAY:-:99}"
RESOLUTION="${SCREEN_RESOLUTION:-1280x800x24}"

# Nettoyage d'éventuels verrous orphelins après redémarrage brutal
rm -f /tmp/.X99-lock \
      /browser-profile/SingletonLock \
      /browser-profile/SingletonSocket \
      /browser-profile/SingletonCookie

Xvfb "$DISPLAY" -screen 0 "$RESOLUTION" -ac +extension RANDR &
sleep 1

openbox-session &

export LANG="${LANG:-fr_FR.UTF-8}"

# Démarrage Chromium avec profil persistant unique (aucun port de débogage exposé)
chromium \
  --no-sandbox \
  --disable-dev-shm-usage \
  --disable-blink-features=AutomationControlled \
  --lang=fr-FR,fr \
  --user-data-dir=/browser-profile \
  --no-first-run \
  --no-default-browser-check \
  --start-maximized \
  "${START_URL:-https://www.google.com}" &

# Serveur VNC lié uniquement à localhost, exposé via WebSocket noVNC authentifié par proxy
x11vnc -display "$DISPLAY" -forever -shared -rfbport 5900 -localhost -nopw &

exec websockify --web=/usr/share/novnc/ 6080 127.0.0.1:5900
