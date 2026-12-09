import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';

let db;
let server;
let base;
let avatarDir;
let cookie;

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Imagen PNG mínima válida por cabecera, con relleno hasta el tamaño pedido. */
function pngBytes(size = 256, filler = 0x11) {
  return Buffer.concat([PNG_HEADER, Buffer.alloc(Math.max(0, size - PNG_HEADER.length), filler)]);
}

const setCookiesOf = (response) =>
  typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : [response.headers.get('set-cookie')].filter(Boolean);

function cookieNamed(response, name) {
  const raw = setCookiesOf(response).find((value) => value.startsWith(`${name}=`));
  return raw ? raw.split(';')[0] : null;
}

const sessionCookieOf = (response) => cookieNamed(response, 'we_anime_session');

const email = `perfil.${Date.now()}@we-anime.test`;
const password = 'anime-seguro-2026';

before(async () => {
  avatarDir = fs.mkdtempSync(path.join(os.tmpdir(), 'we-anime-avatars-'));
  db = openDatabase(':memory:');
  const app = createApp(db, { avatarDir });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://localhost:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
  fs.rmSync(avatarDir, { recursive: true, force: true });
});

const jsonPost = (route, body, session) =>
  fetch(`${base}${route}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(session ? { Cookie: session } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });

const jsonPatch = (route, body, session) =>
  fetch(`${base}${route}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(session ? { Cookie: session } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });

const getWith = (route, session) =>
  fetch(`${base}${route}`, { headers: session ? { Cookie: session } : {} });

const uploadAvatar = (bytes, session, contentType = 'image/png') =>
  fetch(`${base}/api/me/avatar`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      ...(session ? { Cookie: session } : {}),
    },
    body: bytes,
  });

test('el registro tradicional con correo y contraseña sigue funcionando', async () => {
  // La primera cuenta de una instalación nueva administra el panel; el perfil se prueba con una cuenta normal.
  const first = await jsonPost('/api/auth/register', {
    email: `admin.inicial.${Date.now()}@we-anime.test`,
    password,
    displayName: 'Admin Inicial',
  });
  assert.equal(first.status, 201);
  assert.equal((await first.json()).user.role, 'admin');

  const response = await jsonPost('/api/auth/register', {
    email,
    password,
    displayName: 'Fan Perfil',
  });
  assert.ok(response.ok, `el registro debe responder 2xx (recibido ${response.status})`);
  const body = await response.json();
  assert.equal(body.user.email, email);
  assert.equal(body.user.role, 'user');
  assert.equal(body.user.isFounder, false);
  assert.equal(body.user.badge, null);
  assert.equal(body.user.avatarUrl, null);
  cookie = sessionCookieOf(response);
  assert.ok(cookie, 'el registro debe iniciar sesión con una cookie de sesión');
});

test('el perfil editable guarda nombre y descripción en la base de datos', async () => {
  const response = await jsonPatch(
    '/api/me',
    { displayName: 'Wander Fan', bio: 'Colecciono anime de fantasía.' },
    cookie
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.displayName, 'Wander Fan');
  assert.equal(body.user.bio, 'Colecciono anime de fantasía.');

  const stored = db
    .prepare('SELECT display_name AS displayName, bio FROM users WHERE email = ?')
    .get(email);
  assert.equal(stored.displayName, 'Wander Fan');
  assert.equal(stored.bio, 'Colecciono anime de fantasía.');
});

test('los cambios de perfil persisten tras cerrar y volver a iniciar sesión', async () => {
  const logout = await jsonPost('/api/auth/logout', {}, cookie);
  assert.equal(logout.status, 200);

  const login = await jsonPost('/api/auth/login', { email, password });
  assert.equal(login.status, 200);
  const freshCookie = sessionCookieOf(login);
  assert.ok(freshCookie);

  const me = await getWith('/api/auth/me', freshCookie);
  const body = await me.json();
  assert.equal(body.user.displayName, 'Wander Fan');
  assert.equal(body.user.bio, 'Colecciono anime de fantasía.');
  cookie = freshCookie;
});

test('nadie puede ascenderse a sí mismo a FOUNDER desde el navegador', async () => {
  const attempt = await jsonPatch('/api/me', { role: 'founder', displayName: 'Fan Perfil' }, cookie);
  assert.equal(attempt.status, 200);
  const body = await attempt.json();
  assert.equal(body.user.role, 'user');
  assert.equal(body.user.isFounder, false);
  assert.ok(body.ignoredFields.includes('role'));

  const onlyRole = await jsonPatch('/api/me', { role: 'founder', isFounder: true, badge: 'FOUNDER / CEO' }, cookie);
  assert.equal(onlyRole.status, 400);
  const rejected = await onlyRole.json();
  assert.equal(rejected.error, 'protected_fields');

  const stored = db.prepare('SELECT role FROM users WHERE email = ?').get(email);
  assert.equal(stored.role, 'user');
});

test('la descripción y el nombre se validan en el servidor', async () => {
  const longBio = await jsonPatch('/api/me', { bio: 'x'.repeat(400) }, cookie);
  assert.equal(longBio.status, 400);

  const shortName = await jsonPatch('/api/me', { displayName: 'a' }, cookie);
  assert.equal(shortName.status, 400);
});

test('la fotografía de perfil se sube y se guarda en el servidor', async () => {
  const response = await uploadAvatar(pngBytes(256), cookie);
  assert.equal(response.status, 201);
  const body = await response.json();
  const avatarUrl = body.user.avatarUrl;
  assert.match(avatarUrl, /^\/media\/avatars\/u\d+-[a-f0-9]{12}\.png$/);

  const stored = db.prepare('SELECT avatar_url AS avatarUrl FROM users WHERE email = ?').get(email);
  assert.equal(stored.avatarUrl, avatarUrl);

  const files = fs.readdirSync(avatarDir);
  assert.equal(files.length, 1, 'el archivo debe existir en el almacenamiento del servidor');

  const served = await fetch(`${base}${avatarUrl}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/png');
  const bytes = Buffer.from(await served.arrayBuffer());
  assert.equal(bytes.length, 256);
});

test('la fotografía se puede cambiar y la anterior se elimina', async () => {
  const before = await (await getWith('/api/auth/me', cookie)).json();
  const previousUrl = before.user.avatarUrl;

  const response = await uploadAvatar(pngBytes(320, 0x22), cookie);
  assert.equal(response.status, 201);
  const updated = await response.json();
  assert.notEqual(updated.user.avatarUrl, previousUrl);

  const oldFile = await fetch(`${base}${previousUrl}`);
  assert.equal(oldFile.status, 404, 'la imagen anterior ya no debe servirse');
  assert.equal(fs.readdirSync(avatarDir).length, 1);
});

test('la fotografía se puede eliminar y se vuelve al avatar predeterminado', async () => {
  const before = await (await getWith('/api/auth/me', cookie)).json();
  const currentUrl = before.user.avatarUrl;

  const response = await fetch(`${base}/api/me/avatar`, {
    method: 'DELETE',
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.user.avatarUrl, null);

  const stored = db.prepare('SELECT avatar_url AS avatarUrl FROM users WHERE email = ?').get(email);
  assert.equal(stored.avatarUrl, null);
  assert.equal((await fetch(`${base}${currentUrl}`)).status, 404);
  assert.equal(fs.readdirSync(avatarDir).length, 0);
});

test('se rechazan formatos no permitidos, archivos vacíos y excesivos', async () => {
  const text = await uploadAvatar(Buffer.alloc(200, 0x41), cookie);
  assert.equal(text.status, 415);

  const tiny = await uploadAvatar(Buffer.from('abc'), cookie);
  assert.equal(tiny.status, 400);

  const huge = await uploadAvatar(pngBytes(3 * 1024 * 1024), cookie);
  assert.equal(huge.status, 413);

  const stored = db.prepare('SELECT avatar_url AS avatarUrl FROM users WHERE email = ?').get(email);
  assert.equal(stored.avatarUrl, null);
});

test('las rutas de perfil exigen sesión', async () => {
  const me = await fetch(`${base}/api/me`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'Intruso' }),
  });
  assert.equal(me.status, 401);

  const avatar = await uploadAvatar(pngBytes(256), null);
  assert.equal(avatar.status, 401);

  const remove = await fetch(`${base}/api/me/avatar`, { method: 'DELETE' });
  assert.equal(remove.status, 401);
});

test('las fotografías no se sirven desde nombres arbitrarios', async () => {
  const traversal = await fetch(`${base}/media/avatars/..%2F..%2Fserver%2Fdb.js`);
  assert.equal(traversal.status, 404);

  const unknown = await fetch(`${base}/media/avatars/u1-aaaaaaaaaaaa.png`);
  assert.equal(unknown.status, 404);
});
