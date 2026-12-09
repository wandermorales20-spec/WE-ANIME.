import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';

const OWNER_EMAIL = 'propietario@we-anime.test';
const SETUP_KEY = 'clave-maestra-2026';
const PASSWORD = 'anime-seguro-2026';
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const pngBytes = (size = 256, filler = 0x2a) =>
  Buffer.concat([PNG_HEADER, Buffer.alloc(Math.max(0, size - PNG_HEADER.length), filler)]);

let db;
let server;
let base;
let avatarDir;
let cookieA;
let cookieB;

const previousEnv = {
  OWNER_EMAIL: process.env.OWNER_EMAIL,
  FOUNDER_SETUP_KEY: process.env.FOUNDER_SETUP_KEY,
};

before(async () => {
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  process.env.FOUNDER_SETUP_KEY = SETUP_KEY;
  avatarDir = fs.mkdtempSync(path.join(os.tmpdir(), 'we-anime-perfil-'));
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
  if (previousEnv.OWNER_EMAIL === undefined) delete process.env.OWNER_EMAIL;
  else process.env.OWNER_EMAIL = previousEnv.OWNER_EMAIL;
  if (previousEnv.FOUNDER_SETUP_KEY === undefined) delete process.env.FOUNDER_SETUP_KEY;
  else process.env.FOUNDER_SETUP_KEY = previousEnv.FOUNDER_SETUP_KEY;
});

function cookieOf(response, name = 'we_anime_session') {
  const list =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')].filter(Boolean);
  const raw = list.find((value) => value.startsWith(`${name}=`));
  return raw ? raw.split(';')[0] : null;
}

async function register(email, displayName) {
  const response = await fetch(`${base}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, displayName }),
  });
  return { status: response.status, body: await response.json(), cookie: cookieOf(response) };
}

async function login(email, password = PASSWORD) {
  const response = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return { status: response.status, body: await response.json(), cookie: cookieOf(response) };
}

function call(route, { method = 'GET', cookie, body } = {}) {
  return fetch(`${base}/api${route}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const me = async (cookie) => (await call('/auth/me', { cookie })).json();

test('el registro público siempre crea cuentas normales, también la primera', async () => {
  const first = await register('primero@we-anime.test', 'Primero');
  assert.equal(first.status, 201);
  assert.equal(first.body.user.role, 'user');
  assert.equal(first.body.user.isAdmin, false);
  assert.equal(first.body.user.isFounder, false);
  assert.equal(first.body.user.founderPending, false);
  cookieA = first.cookie;

  const second = await register('segundo@we-anime.test', 'Segundo');
  assert.equal(second.status, 201);
  assert.equal(second.body.user.role, 'user');
  assert.equal(second.body.user.isAdmin, false);
  cookieB = second.cookie;
});

test('cada usuario edita solo su propio perfil y no puede subir de rol', async () => {
  const saved = await call('/me', {
    method: 'PATCH',
    cookie: cookieA,
    body: { displayName: 'Aiko', bio: 'Fan del shonen y del slice of life.' },
  });
  assert.equal(saved.status, 200);
  const savedBody = await saved.json();
  assert.equal(savedBody.user.displayName, 'Aiko');
  assert.equal(savedBody.user.bio, 'Fan del shonen y del slice of life.');

  // El otro usuario conserva su perfil intacto.
  const other = await me(cookieB);
  assert.equal(other.user.displayName, 'Segundo');
  assert.equal(other.user.bio, '');

  // Un intento de escalada de privilegios no cambia el rol ni el perfil ajeno.
  const escalation = await call('/me', {
    method: 'PATCH',
    cookie: cookieB,
    body: { displayName: 'Intruso', role: 'admin', isFounder: true },
  });
  assert.ok([200, 400].includes(escalation.status));
  const afterEscalation = await me(cookieB);
  assert.equal(afterEscalation.user.role, 'user');
  assert.equal(afterEscalation.user.isAdmin, false);
  assert.equal(afterEscalation.user.isFounder, false);

  const stillAiko = await me(cookieA);
  assert.equal(stillAiko.user.displayName, 'Aiko');

  // Sin sesión no se puede tocar ningún perfil.
  const anonymous = await call('/me', { method: 'PATCH', body: { displayName: 'Nadie' } });
  assert.equal(anonymous.status, 401);
});

test('nombre y biografía persisten al cerrar sesión y volver a entrar', async () => {
  const out = await call('/auth/logout', { method: 'POST', cookie: cookieA });
  assert.equal(out.status, 200);

  const again = await login('primero@we-anime.test');
  assert.equal(again.status, 200);
  assert.equal(again.body.user.displayName, 'Aiko');
  assert.equal(again.body.user.bio, 'Fan del shonen y del slice of life.');
  cookieA = again.cookie;

  const stored = db
    .prepare('SELECT display_name AS name, bio FROM users WHERE email = ?')
    .get('primero@we-anime.test');
  assert.equal(stored.name, 'Aiko');
  assert.equal(stored.bio, 'Fan del shonen y del slice of life.');
});

test('la foto de perfil se sube, se cambia y se elimina', async () => {
  const upload = (bytes, type = 'image/png') =>
    fetch(`${base}/api/me/avatar`, {
      method: 'POST',
      headers: { 'Content-Type': type, Cookie: cookieA },
      body: bytes,
    });

  const firstUpload = await upload(pngBytes(300, 0x11));
  assert.equal(firstUpload.status, 200);
  const firstUser = (await firstUpload.json()).user;
  assert.match(firstUser.avatarUrl, /^\/media\/avatars\/.+\.png$/);

  const served = await fetch(`${base}${firstUser.avatarUrl}`);
  assert.equal(served.status, 200);
  assert.match(served.headers.get('content-type') ?? '', /image\/png/);
  assert.ok(fs.readdirSync(avatarDir).length >= 1);

  const secondUpload = await upload(pngBytes(320, 0x33));
  assert.equal(secondUpload.status, 200);
  const secondUser = (await secondUpload.json()).user;
  assert.notEqual(secondUser.avatarUrl, firstUser.avatarUrl);
  const oldFile = await fetch(`${base}${firstUser.avatarUrl}`);
  assert.equal(oldFile.status, 404);

  const removed = await call('/me/avatar', { method: 'DELETE', cookie: cookieA });
  assert.equal(removed.status, 200);
  const removedUser = (await removed.json()).user;
  assert.equal(removedUser.avatarUrl, null);
  const goneFile = await fetch(`${base}${secondUser.avatarUrl}`);
  assert.equal(goneFile.status, 404);

  const invalid = await upload(Buffer.from('no soy una imagen'), 'text/plain');
  assert.equal(invalid.status, 400);
});

test('solo el propietario autorizado activa FOUNDER y solo con la clave del servidor', async () => {
  const owner = await register(OWNER_EMAIL, 'Dueño');
  assert.equal(owner.status, 201);
  assert.equal(owner.body.user.role, 'user');
  assert.equal(owner.body.user.founderPending, true);

  const wrongKey = await call('/owner/activate', {
    method: 'POST',
    cookie: owner.cookie,
    body: { key: 'clave-equivocada' },
  });
  assert.equal(wrongKey.status, 403);

  const otherUser = await call('/owner/activate', {
    method: 'POST',
    cookie: cookieB,
    body: { key: SETUP_KEY },
  });
  assert.equal(otherUser.status, 403);

  const activated = await call('/owner/activate', {
    method: 'POST',
    cookie: owner.cookie,
    body: { key: SETUP_KEY },
  });
  assert.equal(activated.status, 200);
  const founder = (await activated.json()).user;
  assert.equal(founder.role, 'founder');
  assert.equal(founder.isFounder, true);
  assert.equal(founder.founderPending, false);

  const storedRole = db
    .prepare('SELECT role FROM users WHERE email = ?')
    .get(OWNER_EMAIL).role;
  assert.equal(storedRole, 'founder');

  // Un usuario normal sigue sin poder activar nada.
  const normal = await me(cookieB);
  assert.equal(normal.user.isFounder, false);
});

test('la pantalla de perfil y el registro con contraseña siguen disponibles', async () => {
  const page = await fetch(`${base}/perfil.html`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Mi perfil/);
  assert.match(html, /Subir foto/);
  assert.match(html, /Biografía/);

  const script = await fetch(`${base}/perfil.js`);
  assert.equal(script.status, 200);

  // La portada mantiene el registro público y el acceso con correo y contraseña.
  const home = await (await fetch(`${base}/`)).text();
  assert.match(home, /Continuar con Google/);
  assert.match(home, /authForm/);
  assert.match(home, /Mi perfil|perfil\.html/);
});
