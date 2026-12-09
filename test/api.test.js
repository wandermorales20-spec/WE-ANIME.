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
    // listen(0) escucha en todas las interfaces con un puerto libre.
    server = app.listen(0, resolve);
  });
  base = `http://localhost:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
});

const getJson = async (path) => {
  const response = await fetch(`${base}${path}`);
  return { status: response.status, body: await response.json() };
};

test('GET /api/health informa el catálogo sembrado', async () => {
  const { status, body } = await getJson('/api/health');
  assert.equal(status, 200);
  assert.equal(body.status, 'ok');
  assert.equal(body.catalog.animes, 12);
  assert.ok(body.catalog.seasons >= 12, 'debe haber temporadas sembradas');
  assert.ok(body.catalog.episodes > 100, 'debe haber episodios sembrados');
});

test('GET /api/genres devuelve los géneros con recuento', async () => {
  const { status, body } = await getJson('/api/genres');
  assert.equal(status, 200);
  assert.equal(body.items.length, 8);
  const accion = body.items.find((genre) => genre.slug === 'accion');
  assert.ok(accion, 'el género accion debe existir');
  assert.ok(accion.total > 0);
});

test('GET /api/animes devuelve el catálogo publicado ordenado por título', async () => {
  const { status, body } = await getJson('/api/animes');
  assert.equal(status, 200);
  assert.equal(body.total, 12);
  assert.equal(body.items.length, 12);
  const titles = body.items.map((item) => item.title);
  assert.deepEqual(titles, [...titles].sort((a, b) => a.localeCompare(b, 'es')));
  const first = body.items[0];
  assert.ok(first.poster.colors.length === 2);
  assert.ok(Array.isArray(first.genres) && first.genres.length > 0);
  assert.ok(first.seasonCount > 0);
  assert.ok(first.episodeCount > 0);
});

test('la búsqueda filtra por nombre y título original', async () => {
  const { body } = await getJson('/api/animes?q=frieren');
  assert.equal(body.total, 1);
  assert.equal(body.items[0].slug, 'frieren');

  const original = await getJson('/api/animes?q=shingeki');
  assert.equal(original.body.total, 1);
  assert.equal(original.body.items[0].slug, 'attack-on-titan');
});

test('los comodines de SQL no rompen la búsqueda', async () => {
  const { body } = await getJson('/api/animes?q=%25');
  assert.equal(body.total, 0);
  assert.deepEqual(body.items, []);
});

test('el filtro por género funciona', async () => {
  const { body } = await getJson('/api/animes?genre=deportes');
  assert.equal(body.total, 1);
  assert.equal(body.items[0].slug, 'haikyuu');
});

test('la paginación informa hasMore y respeta limit/offset', async () => {
  const { body } = await getJson('/api/animes?limit=5&offset=0');
  assert.equal(body.items.length, 5);
  assert.equal(body.hasMore, true);

  const last = await getJson('/api/animes?limit=5&offset=10');
  assert.equal(last.body.items.length, 2);
  assert.equal(last.body.hasMore, false);
});

test('featured=1 devuelve solo los destacados', async () => {
  const { body } = await getJson('/api/animes?featured=1');
  assert.equal(body.total, 2);
  assert.ok(body.items.every((item) => item.featured === true));
});

test('GET /api/animes/:slug incluye temporadas y episodios reales', async () => {
  const { status, body } = await getJson('/api/animes/jujutsu-kaisen');
  assert.equal(status, 200);
  assert.equal(body.anime.title, 'Jujutsu Kaisen');
  assert.equal(body.seasons.length, 2);
  assert.equal(body.seasons[0].number, 1);
  assert.equal(body.seasons[0].episodes.length, 24);
  assert.equal(body.seasons[0].episodes[0].number, 1);
  assert.equal(body.seasons[0].episodes[0].videoUrl, null);
});

test('un slug inexistente responde 404 con JSON', async () => {
  const { status, body } = await getJson('/api/animes/no-existe');
  assert.equal(status, 404);
  assert.equal(body.error, 'not_found');
});

test('una ruta de API desconocida responde 404 JSON', async () => {
  const { status, body } = await getJson('/api/no-existe');
  assert.equal(status, 404);
  assert.equal(body.error, 'not_found');
});

test('la interfaz nueva se sirve en la raíz', async () => {
  const response = await fetch(`${base}/`);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /WE <span>ANIME<\/span>/);
  assert.match(html, /\/app\.js/);
});
