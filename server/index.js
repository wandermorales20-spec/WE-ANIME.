import { createApp } from './app.js';
import { openDatabase, resolveDbPath } from './db.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const dbPath = resolveDbPath();

const db = openDatabase(dbPath);
const app = createApp(db);

const server = app.listen(port, host, () => {
  console.log(`[we-anime] API y web en http://${host}:${port} — base de datos: ${dbPath}`);
});

server.on('error', (error) => {
  console.error('[we-anime] no se pudo iniciar el servidor:', error);
  process.exit(1);
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`[we-anime] cerrando por ${signal}...`);
  server.close(() => {
    try {
      db.close();
    } catch (error) {
      console.error('[we-anime] error al cerrar la base de datos:', error);
    }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 8000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
