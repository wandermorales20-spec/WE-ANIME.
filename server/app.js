import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import catalogRouter from './routes/catalog.js';
import authRouter from './routes/auth.js';
import progressRouter from './routes/progress.js';
import adminRouter from './routes/admin.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.join(moduleDir, '..', 'web');

/**
 * Crea la aplicación Express con la API y el frontend estático.
 * @param {import('better-sqlite3').Database} db
 */
export function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(express.json({ limit: '64kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api', catalogRouter(db));
  app.use('/api', authRouter(db));
  app.use('/api', progressRouter(db));
  app.use('/api', adminRouter(db));
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'not_found', message: 'Ruta de API no encontrada.' });
  });

  app.use(
    express.static(WEB_DIR, {
      index: 'index.html',
      maxAge: '1h',
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    })
  );

  app.use((req, res) => {
    res.status(404).type('text/plain; charset=utf-8').send('404 — Página no encontrada');
  });

  // Express 5: el manejador de errores debe declarar cuatro argumentos.
  app.use((error, req, res, next) => {
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('[we-anime] error no controlado:', error);
    res.status(status).json({
      error: status >= 500 ? 'server_error' : 'bad_request',
      message:
        status >= 500 ? 'Ocurrió un error interno. Inténtalo de nuevo.' : error.message || 'Solicitud no válida.',
    });
  });

  return app;
}
