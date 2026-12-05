import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer as createViteServer } from 'vite';
import { createApiRouter, initBrowserPersistenceHooks, registerUserToken } from './backend/api/routes.ts';
import { isPrimaryUserAllowed, verifyBearerToken } from './backend/auth/supabaseServer.ts';
import { browserManager } from './backend/browser/browserManager.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  initBrowserPersistenceHooks();
  app.use('/api', createApiRouter());

  if (isProduction) {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);

  // Serveur WebSocket dédié au streaming CDP en direct (/ws/browser)
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (request, socket, head) => {
    try {
      const parsed = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (parsed.pathname !== '/ws/browser') {
        // Laisse passer ou ferme proprement les autres chemins non gérés
        return;
      }

      const token = parsed.searchParams.get('token') || '';
      const deviceId = (parsed.searchParams.get('deviceId') || 'web-default').slice(0, 128);
      const deviceName = (parsed.searchParams.get('deviceName') || 'Navigateur Web').slice(0, 120);
      const rawType = parsed.searchParams.get('deviceType') || 'desktop';
      const deviceType = (['desktop', 'mobile', 'tablet'].includes(rawType) ? rawType : 'desktop') as
        | 'desktop'
        | 'mobile'
        | 'tablet';

      const verified = await verifyBearerToken(token);
      if (!verified) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const allowed = await isPrimaryUserAllowed(verified.user.id);
      if (!allowed) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      registerUserToken(verified.user.id, token);

      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, {
          userId: verified.user.id,
          deviceId,
          deviceName,
          deviceType,
        });
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on(
    'connection',
    async (
      ws,
      meta: {
        userId: string;
        deviceId: string;
        deviceName: string;
        deviceType: 'desktop' | 'mobile' | 'tablet';
      }
    ) => {
      const { userId, deviceId, deviceName, deviceType } = meta;

      try {
        await browserManager.registerWebSocketClient(userId, {
          ws,
          deviceId,
          deviceName,
          deviceType,
        });
      } catch (err) {
        ws.send(
          JSON.stringify({
            type: 'error',
            error: err instanceof Error ? err.message : 'Impossible de démarrer Chromium.',
          })
        );
        ws.close();
        return;
      }

      ws.on('message', async (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as {
            type: string;
            [key: string]: unknown;
          };

          if (msg.type === 'input:mouse') {
            await browserManager.dispatchInput(userId, deviceId, {
              kind: 'mouse',
              type: msg.eventType as 'mousePressed' | 'mouseReleased' | 'mouseMoved',
              x: Number(msg.x || 0),
              y: Number(msg.y || 0),
              button: (msg.button as 'left' | 'right' | 'middle') || 'left',
              clickCount: Number(msg.clickCount || 1),
            });
          } else if (msg.type === 'input:wheel') {
            await browserManager.dispatchInput(userId, deviceId, {
              kind: 'wheel',
              x: Number(msg.x || 0),
              y: Number(msg.y || 0),
              deltaX: Number(msg.deltaX || 0),
              deltaY: Number(msg.deltaY || 0),
            });
          } else if (msg.type === 'input:key') {
            await browserManager.dispatchInput(userId, deviceId, {
              kind: 'key',
              type: msg.eventType as 'keyDown' | 'keyUp',
              key: String(msg.key || ''),
              code: String(msg.code || ''),
              text: typeof msg.text === 'string' ? msg.text : undefined,
              windowsVirtualKeyCode:
                typeof msg.keyCode === 'number' ? msg.keyCode : undefined,
              modifiers: typeof msg.modifiers === 'number' ? msg.modifiers : 0,
            });
          } else if (msg.type === 'input:text') {
            await browserManager.dispatchInput(userId, deviceId, {
              kind: 'insertText',
              text: String(msg.text || ''),
            });
          } else if (msg.type === 'viewport:resize') {
            if (browserManager.isController(userId, deviceId)) {
              await browserManager.resizeViewport(
                userId,
                Number(msg.width || 1280),
                Number(msg.height || 800)
              );
            }
          } else if (msg.type === 'control:claim') {
            await browserManager.claimControl(userId, deviceId);
          }
        } catch {
          // Ignorer les trames malformées
        }
      });

      ws.on('close', () => {
        browserManager.unregisterWebSocketClient(userId, ws);
      });
    }
  );

  const gracefulExit = async () => {
    await browserManager.stopAll().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', gracefulExit);
  process.on('SIGTERM', gracefulExit);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Cloud Browser démarré sur http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Erreur fatale serveur:', err);
  process.exit(1);
});
