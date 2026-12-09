import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';

let db;
let server;
let base;

before(async () => {
  db = openDatabase(':memory:');
  const app = createApp(db);
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://localhost:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
});

test('el manifest declara una aplicación instalable en español', async () => {
  const response = await fetch(`${base}/manifest.webmanifest`);
  assert.equal(response.status, 200);
  const manifest = await response.json();
  assert.equal(manifest.short_name, 'WE ANIME');
  assert.equal(manifest.lang, 'es');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);

  const sizes = manifest.icons.map((icon) => icon.sizes);
  assert.ok(sizes.includes('192x192'), 'falta el icono de 192 px');
  assert.ok(sizes.includes('512x512'), 'falta el icono de 512 px');
  assert.ok(
    manifest.icons.some((icon) => icon.purpose === 'maskable'),
    'falta un icono maskable para Android'
  );
});

test('los iconos del manifest existen y son PNG', async () => {
  for (const path of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png']) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 200, `${path} no responde`);
    assert.equal(response.headers.get('content-type'), 'image/png', `${path} no es PNG`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.ok(bytes.length > 1000, `${path} parece vacío`);
    // Firma PNG
    assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  }
});

test('el service worker se sirve como JavaScript y no cachea la API', async () => {
  const response = await fetch(`${base}/sw.js`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /javascript/);
  const source = await response.text();
  assert.match(source, /self\.addEventListener\('install'/);
  assert.match(source, /self\.addEventListener\('fetch'/);
  assert.match(source, /pathname\.startsWith\('\/api\/'\)/);
  assert.match(source, /offline\.html/);
});

test('la página sin conexión y el registro del service worker están disponibles', async () => {
  const offline = await fetch(`${base}/offline.html`);
  assert.equal(offline.status, 200);
  assert.match(await offline.text(), /Sin conexión/);

  const pwa = await fetch(`${base}/pwa.js`);
  assert.equal(pwa.status, 200);
  const source = await pwa.text();
  assert.match(source, /serviceWorker\.register/);
  assert.match(source, /beforeinstallprompt/);
});

test('la portada enlaza el manifest y registra la aplicación instalable', async () => {
  const response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon" href="\/icons\/icon-192\.png"/);
  assert.match(html, /src="\/pwa\.js"/);
  assert.match(html, /id="installBtn"/);
});
