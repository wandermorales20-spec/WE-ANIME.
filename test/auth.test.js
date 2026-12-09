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

const post = (path, body, cookie) =>
  fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });

const request = (path, method, cookie) =>
  fetch(`${base}${path}`, {
    method,
    headers: cookie ? { Cookie: cookie } : {},
  });

const getSetCookies = (response) =>
  typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);

function sessionCookieOf(response) {
  const raw = getSetCookies(response).find((value) => value.startsWith('we_anime_session='));
  return raw ? raw.split(';')[0] : null;
}

let counter = 0;
function uniqueEmail() {
  counter += 1;
  return `fan${counter}.${Date.now()}@we-anime.test`;
}

async function registerUser(overrides = {}) {
  const email = overrides.email ?? uniqueEmail();
  const password = overrides.password ?? 'anime-seguro-2026';
  const displayName = overrides.displayName ?? 'Fan de prueba';
  const response = await post('/api/auth/register', { email, password, displayName });
  const body = await response.json();
  return { response, body, cookie: sessionCookieOf(response), email, password };
}

test('el registro crea la cuenta y una sesión con cookie httpOnly', async () => {
  const { response, body, cookie, email } = await registerUser({ displayName: 'Sakura' });
  assert.equal(response.status, 201);
  assert.equal(body.user.email, email);
  assert.equal(body.user.displayName, 'Sakura');
  assert.equal(body.user.role, 'admin'); // el primer registro de la instalación administra el panel
  assert.ok(!('password' in body.user));
  assert.ok(!('passwordHash' in body.user));
  assert.ok(cookie, 'debe devolver la cookie de sesión');

  const rawCookie = getSetCookies(response).find((value) => value.startsWith('we_anime_session='));
  assert.match(rawCookie, /HttpOnly/);
  assert.match(rawCookie, /SameSite=Lax/);
});

test('la contraseña se guarda cifrada con scrypt, nunca en claro', async () => {
  const { email, password } = await registerUser();
  const row = db.prepare('SELECT password_hash AS hash FROM users WHERE email = ?').get(email);
  assert.ok(row, 'el usuario debe existir en la base de datos');
  assert.match(row.hash, /^scrypt\$/);
  assert.ok(!row.hash.includes(password), 'el hash no debe contener la contraseña');
});

test('GET /api/auth/me devuelve el usuario con sesión y null sin sesión', async () => {
  const { cookie, body } = await registerUser();

  const withSession = await request('/api/auth/me', 'GET', cookie);
  const sessionBody = await withSession.json();
  assert.equal(withSession.status, 200);
  assert.equal(sessionBody.user.email, body.user.email);

  const anonymous = await fetch(`${base}/api/auth/me`);
  const anonymousBody = await anonymous.json();
  assert.equal(anonymous.status, 200);
  assert.equal(anonymousBody.user, null);
});

test('no permite dos cuentas con el mismo correo', async () => {
  const { email, password } = await registerUser();
  const duplicate = await post('/api/auth/register', {
    email,
    password,
    displayName: 'Otra persona',
  });
  const body = await duplicate.json();
  assert.equal(duplicate.status, 409);
  assert.equal(body.error, 'email_taken');
});

test('valida correo y longitud de contraseña', async () => {
  const badEmail = await post('/api/auth/register', {
    email: 'no-es-un-correo',
    password: 'contraseña-larga',
  });
  assert.equal(badEmail.status, 400);
  assert.equal((await badEmail.json()).error, 'invalid_email');

  const shortPassword = await post('/api/auth/register', {
    email: uniqueEmail(),
    password: 'corta',
  });
  assert.equal(shortPassword.status, 400);
  assert.equal((await shortPassword.json()).error, 'invalid_password');
});

test('el inicio de sesión acepta la contraseña correcta y rechaza la incorrecta', async () => {
  const { email, password } = await registerUser();

  const wrong = await post('/api/auth/login', { email, password: 'contraseña-equivocada' });
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).error, 'invalid_credentials');

  const unknown = await post('/api/auth/login', {
    email: uniqueEmail(),
    password: 'contraseña-equivocada',
  });
  assert.equal(unknown.status, 401);

  const ok = await post('/api/auth/login', { email, password });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.user.email, email);
  assert.ok(sessionCookieOf(ok));
});

test('los favoritos requieren sesión', async () => {
  const anonymous = await fetch(`${base}/api/me/favorites`);
  assert.equal(anonymous.status, 401);
  assert.equal((await anonymous.json()).error, 'unauthorized');
});

test('los favoritos se guardan y se leen desde la cuenta', async () => {
  const { cookie } = await registerUser();

  const put = await request('/api/me/favorites/frieren', 'PUT', cookie);
  assert.equal(put.status, 200);
  assert.equal((await put.json()).saved, true);

  const list = await request('/api/me/favorites', 'GET', cookie);
  const body = await list.json();
  assert.equal(list.status, 200);
  assert.equal(body.items.length, 1);
  const item = body.items[0];
  assert.equal(item.slug, 'frieren');
  assert.equal(item.title, 'Frieren');
  assert.ok(Array.isArray(item.genres) && item.genres.length > 0);
  assert.ok(item.seasonCount > 0 && item.episodeCount > 0);

  const remove = await request('/api/me/favorites/frieren', 'DELETE', cookie);
  assert.equal(remove.status, 200);
  const after = await (await request('/api/me/favorites', 'GET', cookie)).json();
  assert.deepEqual(after.items, []);
});

test('solo se pueden guardar títulos publicados del catálogo', async () => {
  const { cookie } = await registerUser();
  const missing = await request('/api/me/favorites/no-existe', 'PUT', cookie);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error, 'not_found');
});

test('la sincronización fusiona los favoritos locales del navegador', async () => {
  const { cookie } = await registerUser();
  const response = await post(
    '/api/me/favorites/sync',
    { slugs: ['frieren', 'haikyuu', 'no-existe', 42] },
    cookie
  );
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.added, 2);

  const again = await post('/api/me/favorites/sync', { slugs: ['frieren'] }, cookie);
  assert.equal((await again.json()).added, 0, 'no debe duplicar favoritos');

  const list = await (await request('/api/me/favorites', 'GET', cookie)).json();
  assert.equal(list.items.length, 2);
});

test('cada cuenta ve solo sus propios favoritos', async () => {
  const first = await registerUser();
  const second = await registerUser();

  await request('/api/me/favorites/jujutsu-kaisen', 'PUT', first.cookie);

  const firstList = await (await request('/api/me/favorites', 'GET', first.cookie)).json();
  const secondList = await (await request('/api/me/favorites', 'GET', second.cookie)).json();
  assert.equal(firstList.items.length, 1);
  assert.deepEqual(secondList.items, []);
});

test('cerrar sesión invalida la cookie en el servidor', async () => {
  const { cookie } = await registerUser();
  const logout = await post('/api/auth/logout', {}, cookie);
  assert.equal(logout.status, 200);

  const after = await (await request('/api/auth/me', 'GET', cookie)).json();
  assert.equal(after.user, null);

  const favorites = await request('/api/me/favorites', 'GET', cookie);
  assert.equal(favorites.status, 401);
});
