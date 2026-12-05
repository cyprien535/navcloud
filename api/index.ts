import express from 'express';
import { createApiRouter } from '../backend/api/routes.ts';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

// Normalise les réécritures Vercel (?__path=...) vers le routeur /api/*
app.use((req, _res, next) => {
  if (typeof req.query.__path === 'string') {
    const rawPath = req.query.__path;
    delete req.query.__path;
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query)) {
      if (typeof v === 'string') {
        params.set(k, v);
      } else if (Array.isArray(v)) {
        for (const item of v) {
          params.append(k, String(item));
        }
      }
    }
    const qs = params.toString();
    req.url = `/api/${rawPath.replace(/^\/+/, '')}${qs ? `?${qs}` : ''}`;
  }
  next();
});

const apiRouter = createApiRouter();
app.use('/api', apiRouter);
app.use('/', apiRouter);

export default app;
