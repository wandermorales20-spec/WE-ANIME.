import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';

let db;
let server;
let base;
let adminCookie;
let userCookie;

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

async function register(email, displayName = 'Admin') {
  const response = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'clave-segura-2026', displayName }),
  });
  const body = await response.json();
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0];
  return { status: response.status, cookie, body };
}

function call(path, { method = 'GET', cookie, body } = {}) {
  return fetch(`${base}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('el registro público crea cuentas normales y el rol se concede solo en el servidor', async () => {
  const first = await register('admin@we-anime.test', 'Admin');
  assert.equal(first.status, 201);
  // Nadie obtiene permisos por registrarse: el rol inicial siempre es usuario normal.
  assert.equal(first.body.user.role, 'user');
  assert.equal(first.body.user.isAdmin, false);
  assert.equal(first.body.user.isFounder, false);
  // El rol administrativo se concede en el servidor (base de datos/panel), nunca desde el registro.
  db.prepare("UPDATE users SET role = 'admin' WHERE email = ?").run('admin@we-anime.test');
  adminCookie = first.cookie;

  const second = await register('fan@we-anime.test', 'Fan');
  assert.equal(second.status, 201);
  assert.equal(second.body.user.role, 'user');
  userCookie = second.cookie;
});

test('el panel exige sesión', async () => {
  const response = await call('/admin/summary');
  assert.equal(response.status, 401);
});

test('el panel rechaza a usuarios sin rol admin', async () => {
  const response = await call('/admin/summary', { cookie: userCookie });
  assert.equal(response.status, 403);
  const body = await response.json();
  assert.equal(body.error, 'forbidden');
});

test('el administrador ve el resumen del sistema', async () => {
  const response = await call('/admin/summary', { cookie: adminCookie });
  assert.equal(response.status, 200);
  const summary = await response.json();
  assert.ok(summary.animes >= 12);
  assert.equal(summary.users, 2);
  assert.equal(summary.admins, 1);
  assert.ok(Number.isInteger(summary.episodesWithVideo));
});

test('crear un borrador no lo publica en el catálogo público', async () => {
  const response = await call('/admin/animes', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      title: 'Serie de Prueba Admin',
      year: 2026,
      type: 'TV',
      status: 'draft',
      synopsis: 'Título creado desde el panel de administración.',
      genres: ['Acción', 'Prueba'],
    },
  });
  assert.equal(response.status, 201);
  const { anime } = await response.json();
  assert.equal(anime.slug, 'serie-de-prueba-admin');
  assert.equal(anime.status, 'draft');

  const publicDetail = await call('/animes/serie-de-prueba-admin');
  assert.equal(publicDetail.status, 404);

  const list = await call('/animes?q=Serie de Prueba Admin');
  const listBody = await list.json();
  assert.equal(listBody.total, 0);
});

test('publicar el título lo expone en el catálogo real', async () => {
  const response = await call('/admin/animes/serie-de-prueba-admin', {
    method: 'PATCH',
    cookie: adminCookie,
    body: { status: 'published' },
  });
  assert.equal(response.status, 200);
  const { anime } = await response.json();
  assert.equal(anime.status, 'published');

  const detail = await call('/animes/serie-de-prueba-admin');
  assert.equal(detail.status, 200);
  const body = await detail.json();
  assert.equal(body.anime.title, 'Serie de Prueba Admin');
  assert.deepEqual(body.anime.genres, ['Acción', 'Prueba']);
});

test('el administrador añade temporada y episodio con vídeo autorizado', async () => {
  const seasonResponse = await call('/admin/animes/serie-de-prueba-admin/seasons', {
    method: 'POST',
    cookie: adminCookie,
    body: { number: 1, title: 'Temporada 1' },
  });
  assert.equal(seasonResponse.status, 201);
  const { season } = await seasonResponse.json();
  assert.equal(season.number, 1);

  const episodeResponse = await call(`/admin/seasons/${season.id}/episodes`, {
    method: 'POST',
    cookie: adminCookie,
    body: {
      number: 1,
      title: 'Episodio de prueba',
      videoUrl: 'https://example.com/video-autorizado.mp4',
      durationSeconds: 1440,
    },
  });
  assert.equal(episodeResponse.status, 201);
  const { episode } = await episodeResponse.json();
  assert.equal(episode.number, 1);
  assert.equal(episode.published, true);

  const detail = await call('/animes/serie-de-prueba-admin');
  const body = await detail.json();
  assert.equal(body.seasons.length, 1);
  assert.equal(body.seasons[0].episodes.length, 1);
  assert.equal(body.seasons[0].episodes[0].videoUrl, 'https://example.com/video-autorizado.mp4');
  assert.equal(body.anime.episodeCount, 1);
});

test('rechaza URLs de vídeo que no sean http(s)', async () => {
  const { seasons } = await (await call('/admin/animes/serie-de-prueba-admin/seasons', {
    cookie: adminCookie,
  })).json();
  const response = await call(`/admin/seasons/${seasons[0].id}/episodes`, {
    method: 'POST',
    cookie: adminCookie,
    body: { number: 2, title: 'Peligroso', videoUrl: 'javascript:alert(1)' },
  });
  assert.equal(response.status, 400);
  const body = await response.json();
  assert.equal(body.error, 'invalid_video_url');
});

test('ocultar un episodio lo quita del detalle público y volver a publicarlo lo devuelve', async () => {
  const { episodes } = await (await call('/admin/animes/serie-de-prueba-admin/seasons', {
    cookie: adminCookie,
  })).json();
  const episodeId = episodes[0].id;

  const hide = await call(`/admin/episodes/${episodeId}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { published: false },
  });
  assert.equal(hide.status, 200);
  const hidden = await (await call('/animes/serie-de-prueba-admin')).json();
  assert.equal(hidden.seasons[0].episodes.length, 0);

  const show = await call(`/admin/episodes/${episodeId}`, {
    method: 'PATCH',
    cookie: adminCookie,
    body: { published: true },
  });
  assert.equal(show.status, 200);
  const visible = await (await call('/animes/serie-de-prueba-admin')).json();
  assert.equal(visible.seasons[0].episodes.length, 1);
});

test('un usuario normal no puede modificar el catálogo', async () => {
  const response = await call('/admin/animes/frieren', {
    method: 'PATCH',
    cookie: userCookie,
    body: { status: 'hidden' },
  });
  assert.equal(response.status, 403);
  const detail = await call('/animes/frieren');
  assert.equal(detail.status, 200);
});

test('eliminar un episodio lo borra de la base de datos', async () => {
  const { episodes } = await (await call('/admin/animes/serie-de-prueba-admin/seasons', {
    cookie: adminCookie,
  })).json();
  const episodeId = episodes[0].id;

  const removed = await call(`/admin/episodes/${episodeId}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(removed.status, 200);

  const again = await call(`/admin/episodes/${episodeId}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(again.status, 404);

  const detail = await (await call('/animes/serie-de-prueba-admin')).json();
  assert.equal(detail.seasons[0].episodes.length, 0);
});

test('no permite duplicar la URL de un título existente', async () => {
  const response = await call('/admin/animes', {
    method: 'POST',
    cookie: adminCookie,
    body: { title: 'Serie de Prueba Admin' },
  });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.error, 'slug_taken');
});

test('solo un administrador elimina cuentas, sin tocar al propietario ni a sí mismo', async () => {
  const victim = await register(`borrar.${Date.now()}@we-anime.test`, 'Cuenta Temporal');
  assert.equal(victim.status, 201);
  const victimId = victim.body.user.id;

  const notAdmin = await call(`/admin/users/${victimId}`, {
    method: 'DELETE',
    cookie: victim.cookie,
  });
  assert.equal(notAdmin.status, 403);

  const me = await (await call('/auth/me', { cookie: adminCookie })).json();
  const self = await call(`/admin/users/${me.user.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(self.status, 400);

  const owner = await register(`propietario.${Date.now()}@we-anime.test`, 'Propietario');
  db.prepare("UPDATE users SET role = 'founder' WHERE id = ?").run(owner.body.user.id);
  const protectedOwner = await call(`/admin/users/${owner.body.user.id}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(protectedOwner.status, 403);
  db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(owner.body.user.id);

  const removed = await call(`/admin/users/${victimId}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(removed.status, 200);

  const again = await call(`/admin/users/${victimId}`, {
    method: 'DELETE',
    cookie: adminCookie,
  });
  assert.equal(again.status, 404);

  const session = await (await call('/auth/me', { cookie: victim.cookie })).json();
  assert.equal(session.user, null);
});
