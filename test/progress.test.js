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

async function register(email) {
  const response = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'clave-segura-2026', displayName: 'Progreso' }),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.getSetCookie()[0].split(';')[0];
  return { cookie, body: await response.json() };
}

async function firstEpisode() {
  const response = await fetch(`${base}/api/animes/frieren`);
  const body = await response.json();
  return body.seasons[0].episodes[0];
}

test('el detalle de un anime expone el id de cada episodio', async () => {
  const episode = await firstEpisode();
  assert.ok(Number.isInteger(episode.id) && episode.id > 0);
  assert.equal(typeof episode.title, 'string');
});

test('el progreso requiere una cuenta', async () => {
  const episode = await firstEpisode();
  const response = await fetch(`${base}/api/me/progress/${episode.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ positionSeconds: 60, durationSeconds: 1440 }),
  });
  assert.equal(response.status, 401);
});

test('guardar avance deja el episodio en continuar viendo', async () => {
  const { cookie } = await register('progreso1@we-anime.test');
  const episode = await firstEpisode();

  const save = await fetch(`${base}/api/me/progress/${episode.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ positionSeconds: 300, durationSeconds: 1440 }),
  });
  assert.equal(save.status, 200);
  const saved = await save.json();
  assert.equal(saved.completed, false);
  assert.equal(saved.positionSeconds, 300);

  const list = await fetch(`${base}/api/me/progress`, { headers: { Cookie: cookie } });
  const { items } = await list.json();
  assert.equal(items.length, 1);
  assert.equal(items[0].anime.slug, 'frieren');
  assert.equal(items[0].episodeNumber, episode.number);
  assert.equal(items[0].positionSeconds, 300);
  assert.equal(items[0].durationSeconds, 1440);
});

test('al completar, la serie sigue en continuar viendo con el siguiente episodio', async () => {
  const { cookie } = await register('progreso2@we-anime.test');
  const episode = await firstEpisode();

  await fetch(`${base}/api/me/progress/${episode.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ positionSeconds: 60, durationSeconds: 1440 }),
  });

  const finish = await fetch(`${base}/api/me/progress/${episode.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ positionSeconds: 1440, durationSeconds: 1440 }),
  });
  const finished = await finish.json();
  assert.equal(finished.completed, true);

  const continueList = await fetch(`${base}/api/me/progress`, { headers: { Cookie: cookie } });
  const { items: continueItems } = await continueList.json();
  assert.equal(continueItems.length, 1);
  assert.equal(continueItems[0].completed, true);
  assert.equal(continueItems[0].episodeNumber, episode.number);
  assert.equal(continueItems[0].nextEpisode.number, episode.number + 1);

  const animeList = await fetch(`${base}/api/me/progress/anime/frieren`, {
    headers: { Cookie: cookie },
  });
  const { items } = await animeList.json();
  assert.equal(items.length, 1);
  assert.equal(items[0].completed, true);
});

test('la posición se recorta al duración del episodio', async () => {
  const { cookie } = await register('progreso3@we-anime.test');
  const episode = await firstEpisode();

  const response = await fetch(`${base}/api/me/progress/${episode.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ positionSeconds: 999999, durationSeconds: 1440 }),
  });
  const body = await response.json();
  assert.equal(body.positionSeconds, 1440);
  assert.equal(body.completed, true);
});

test('no se guarda progreso de un episodio inexistente', async () => {
  const { cookie } = await register('progreso4@we-anime.test');
  const response = await fetch(`${base}/api/me/progress/999999`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({ positionSeconds: 10, durationSeconds: 1440 }),
  });
  assert.equal(response.status, 404);
});

test('cada cuenta ve solo su propio progreso', async () => {
  const first = await register('progreso5@we-anime.test');
  const second = await register('progreso6@we-anime.test');
  const episode = await firstEpisode();

  await fetch(`${base}/api/me/progress/${episode.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: first.cookie },
    body: JSON.stringify({ positionSeconds: 120, durationSeconds: 1440 }),
  });

  const other = await fetch(`${base}/api/me/progress`, { headers: { Cookie: second.cookie } });
  assert.deepEqual((await other.json()).items, []);
});
