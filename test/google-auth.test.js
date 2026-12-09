import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createApp } from '../server/app.js';
import { openDatabase } from '../server/db.js';

const OWNER_EMAIL = 'owner@we-anime.test';
const CLIENT_ID = 'test-client-id.apps.googleusercontent.com';

let db;
let server;
let base;
let avatarDir;
let adminCookie;
let counter = 0;

// Identidad que devolverá el proveedor simulado en la siguiente llamada.
const identityRef = {
  current: {
    sub: 'google-sub-1',
    email: 'fan.google@we-anime.test',
    email_verified: 'true',
    iss: 'https://accounts.google.com',
    name: 'Fan Google',
    picture: 'https://lh3.googleusercontent.com/a/fan.png',
    aud: CLIENT_ID,
  },
};

/** Simula los dos puntos de Google usados por el servidor (token y tokeninfo). */
async function fakeGoogleFetch(url) {
  const target = String(url);
  if (target.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    return new Response(JSON.stringify(identityRef.current), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (target.startsWith('https://oauth2.googleapis.com/token')) {
    return new Response(JSON.stringify({ id_token: 'id-token-simulado', access_token: 'a' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  throw new Error(`Llamada no esperada a Google: ${target}`);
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

async function googleLogin(identity) {
  identityRef.current = identity;
  const start = await fetch(`${base}/api/auth/google/start`, { redirect: 'manual' });
  const location = start.headers.get('location') ?? '';
  const state = new URL(location, base).searchParams.get('state');
  const stateCookie = cookieNamed(start, 'we_anime_oauth_state');
  const callback = await fetch(
    `${base}/api/auth/google/callback?code=codigo-de-prueba&state=${encodeURIComponent(state ?? '')}`,
    { redirect: 'manual', headers: stateCookie ? { Cookie: stateCookie } : {} }
  );
  return { start, location, state, callback, session: sessionCookieOf(callback) };
}

const meOf = async (session) => {
  const response = await fetch(`${base}/api/auth/me`, { headers: session ? { Cookie: session } : {} });
  return (await response.json()).user;
};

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

const uniqueEmail = () => {
  counter += 1;
  return `cuenta${counter}.${Date.now()}@we-anime.test`;
};

before(async () => {
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = 'secreto-solo-del-servidor';
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  delete process.env.FOUNDER_SETUP_KEY;

  avatarDir = fs.mkdtempSync(path.join(os.tmpdir(), 'we-anime-oauth-'));
  db = openDatabase(':memory:');
  const app = createApp(db, { avatarDir, googleFetch: fakeGoogleFetch });
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://localhost:${server.address().port}`;
});

after(() => {
  server?.close();
  db?.close();
  fs.rmSync(avatarDir, { recursive: true, force: true });
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  delete process.env.OWNER_EMAIL;
});

test('el servidor publica qué métodos de acceso están disponibles', async () => {
  const response = await fetch(`${base}/api/auth/providers`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.google, true);
  assert.equal(body.password, true, 'el registro tradicional debe seguir disponible');
});

test('el inicio de sesión con Google redirige con state y sin secretos en la URL', async () => {
  const start = await fetch(`${base}/api/auth/google/start`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const location = start.headers.get('location') ?? '';
  assert.match(location, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  assert.match(location, /client_id=test-client-id/);
  assert.match(location, /response_type=code/);
  assert.match(location, /scope=[^&]*email/);
  assert.ok(
    decodeURIComponent(location).includes('/api/auth/google/callback'),
    'la redirección debe volver al servidor'
  );
  assert.ok(!location.includes('secreto-solo-del-servidor'), 'el secreto nunca viaja al navegador');

  const state = new URL(location).searchParams.get('state');
  assert.ok(state && state.length >= 16, 'el state debe ser impredecible');
  assert.ok(cookieNamed(start, 'we_anime_oauth_state'), 'el state debe guardarse en cookie HttpOnly');
});

test('el callback rechaza peticiones sin state válido', async () => {
  const noState = await fetch(`${base}/api/auth/google/callback?code=abc`, { redirect: 'manual' });
  assert.equal(noState.status, 302);
  assert.match(noState.headers.get('location') ?? '', /reason=invalid_state/);

  const forged = await fetch(`${base}/api/auth/google/callback?code=abc&state=inventado`, {
    redirect: 'manual',
    headers: { Cookie: 'we_anime_oauth_state=otro-valor' },
  });
  assert.equal(forged.status, 302);
  assert.match(forged.headers.get('location') ?? '', /reason=invalid_state/);
});

test('el primer acceso con Google crea la cuenta automáticamente', async () => {
  const { callback, session } = await googleLogin(identityRef.current);
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get('location') ?? '', /google=ok/);
  assert.ok(session, 'el callback debe iniciar sesión');

  const user = await meOf(session);
  assert.equal(user.email, 'fan.google@we-anime.test');
  assert.equal(user.displayName, 'Fan Google');
  assert.equal(user.provider, 'google');
  assert.equal(user.emailVerified, true);
  assert.equal(user.role, 'user');
  assert.equal(user.isFounder, false);
  assert.equal(user.badge, null);

  const stored = db
    .prepare('SELECT password_hash AS passwordHash, google_sub AS googleSub FROM users WHERE email = ?')
    .get('fan.google@we-anime.test');
  assert.equal(stored.googleSub, 'google-sub-1');
  assert.equal(stored.passwordHash, '', 'no se guarda ninguna contraseña de Google');
});

test('un segundo acceso con Google inicia sesión en la misma cuenta', async () => {
  const { session } = await googleLogin(identityRef.current);
  const user = await meOf(session);
  const count = db
    .prepare('SELECT COUNT(*) AS count FROM users WHERE email = ?')
    .get('fan.google@we-anime.test').count;
  assert.equal(count, 1, 'no debe duplicar la cuenta');
  assert.equal(user.email, 'fan.google@we-anime.test');
});

test('una cuenta con contraseña se vincula a Google conservando su acceso', async () => {
  const email = uniqueEmail();
  const password = 'anime-seguro-2026';
  const register = await jsonPost('/api/auth/register', { email, password, displayName: 'Cuenta Local' });
  assert.equal(register.status, 201);
  const registeredUser = (await register.json()).user;
  const before = await meOf(sessionCookieOf(register));

  const { session } = await googleLogin({
    ...identityRef.current,
    sub: 'google-sub-vinculada',
    email,
    name: 'Cuenta Local',
  });
  const linked = await meOf(session);
  assert.equal(linked.id, before.id, 'la vinculación debe reutilizar el perfil existente');
  assert.equal(linked.provider, 'linked');
  assert.equal(linked.emailVerified, true);
  assert.equal(registeredUser.id, linked.id);

  // La contraseña anterior sigue funcionando después de vincular.
  const login = await jsonPost('/api/auth/login', { email, password });
  assert.equal(login.status, 200);
});

test('una cuenta creada solo con Google no puede entrar con contraseña', async () => {
  const email = 'solo.google@we-anime.test';
  await googleLogin({ ...identityRef.current, sub: 'google-sub-solo', email, name: 'Solo Google' });
  const login = await jsonPost('/api/auth/login', { email, password: 'cualquier-cosa-2026' });
  assert.equal(login.status, 401);
  assert.equal((await login.json()).error, 'use_google');
});

test('el correo autorizado recibe FOUNDER/OWNER y la insignia FOUNDER / CEO', async () => {
  const { session } = await googleLogin({
    ...identityRef.current,
    sub: 'google-sub-owner',
    email: OWNER_EMAIL,
    name: 'Wander Morales',
  });
  const user = await meOf(session);
  assert.equal(user.role, 'founder');
  assert.equal(user.isFounder, true);
  assert.equal(user.isAdmin, true);
  assert.deepEqual(user.badge, { id: 'founder', label: 'FOUNDER / CEO' });

  const founders = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'founder'").get().count;
  assert.equal(founders, 1);
});

test('una cuenta ajena nunca recibe el rol de propietario aunque su correo se parezca', async () => {
  const impostor = await googleLogin({
    ...identityRef.current,
    sub: 'google-sub-impostor',
    email: 'wandermorales20@gmail.com.evil.test',
    name: 'Impostor',
  });
  const user = await meOf(impostor.session);
  assert.equal(user.role, 'user');
  assert.equal(user.isFounder, false);
  assert.equal(user.badge, null);
});

test('un correo sin verificar no puede acceder ni obtiene el rol de propietario', async () => {
  const { callback, session } = await googleLogin({
    ...identityRef.current,
    sub: 'google-sub-unverified',
    email: OWNER_EMAIL,
    email_verified: 'false',
  });
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get('location') ?? '', /google=error/);
  assert.match(callback.headers.get('location') ?? '', /reason=verification_failed/);
  assert.equal(session, null, 'no debe crearse sesión para un correo sin verificar');

  const created = db.prepare('SELECT COUNT(*) AS count FROM users WHERE google_sub = ?').get(
    'google-sub-unverified'
  ).count;
  assert.equal(created, 0, 'no debe crearse la cuenta');
  const founders = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'founder'").get().count;
  assert.equal(founders, 1, 'el propietario sigue siendo la única cuenta con ese rol');
});

test('el panel no puede conceder FOUNDER y protege la cuenta del propietario', async () => {
  const adminEmail = uniqueEmail();
  const register = await jsonPost('/api/auth/register', {
    email: adminEmail,
    password: 'anime-seguro-2026',
    displayName: 'Admin Pruebas',
  });
  adminCookie = sessionCookieOf(register);
  const registered = await meOf(adminCookie);
  // El rol de administración se concede en el servidor, nunca desde el navegador.
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(registered.id);
  const admin = await meOf(adminCookie);
  assert.equal(admin.role, 'admin');

  const ownerRow = db.prepare('SELECT id FROM users WHERE role = ?').get('founder');
  const victim = db.prepare('SELECT id FROM users WHERE email = ?').get('solo.google@we-anime.test');

  const promote = await jsonPatch(`/api/admin/users/${victim.id}`, { role: 'founder' }, adminCookie);
  assert.equal(promote.status, 403);
  assert.equal((await promote.json()).error, 'forbidden_role');

  const demoteOwner = await jsonPatch(`/api/admin/users/${ownerRow.id}`, { role: 'admin' }, adminCookie);
  assert.equal(demoteOwner.status, 403);

  const stillOwner = db.prepare('SELECT role FROM users WHERE id = ?').get(ownerRow.id);
  assert.equal(stillOwner.role, 'founder');
  const victimRole = db.prepare('SELECT role FROM users WHERE id = ?').get(victim.id);
  assert.equal(victimRole.role, 'user');
});

test('el panel sí puede nombrar moderadores y queda registrado en la auditoría', async () => {
  const victim = db.prepare('SELECT id FROM users WHERE email = ?').get('solo.google@we-anime.test');
  const promote = await jsonPatch(`/api/admin/users/${victim.id}`, { role: 'moderator' }, adminCookie);
  assert.equal(promote.status, 200);
  assert.equal((await promote.json()).user.role, 'moderator');

  const audit = await fetch(`${base}/api/admin/audit`, { headers: { Cookie: adminCookie } });
  const events = (await audit.json()).items;
  assert.ok(events.some((event) => event.action === 'role_changed'));

  // El moderador moderación de reportes, pero no administra usuarios ni animes.
  const moderatorSession = (
    await googleLogin({
      ...identityRef.current,
      sub: 'google-sub-solo',
      email: 'solo.google@we-anime.test',
      name: 'Solo Google',
      email_verified: 'true',
    })
  ).session;
  assert.ok(moderatorSession, 'el moderador debe poder iniciar sesión con Google');
  const reports = await fetch(`${base}/api/admin/reports`, { headers: { Cookie: moderatorSession } });
  assert.equal(reports.status, 200);

  const users = await fetch(`${base}/api/admin/users`, { headers: { Cookie: moderatorSession } });
  assert.equal(users.status, 403);

  const animes = await fetch(`${base}/api/admin/animes`, { headers: { Cookie: moderatorSession } });
  assert.equal(animes.status, 403);
});

test('el cierre de sesión invalida la cookie del servidor', async () => {
  const { session } = await googleLogin({
    ...identityRef.current,
    sub: 'google-sub-logout',
    email: 'salir@we-anime.test',
    name: 'Salir',
  });
  const logout = await jsonPost('/api/auth/logout', {}, session);
  assert.equal(logout.status, 200);

  const after = await fetch(`${base}/api/auth/me`, { headers: { Cookie: session } });
  assert.equal((await after.json()).user, null);
});

test('sin claves configuradas el botón de Google falla de forma controlada', async () => {
  delete process.env.GOOGLE_CLIENT_ID;
  delete process.env.GOOGLE_CLIENT_SECRET;
  try {
    const providers = await (await fetch(`${base}/api/auth/providers`)).json();
    assert.equal(providers.google, false);
    assert.equal(providers.password, true);

    const start = await fetch(`${base}/api/auth/google/start`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    assert.match(start.headers.get('location') ?? '', /reason=not_configured/);
  } finally {
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    process.env.GOOGLE_CLIENT_SECRET = 'secreto-solo-del-servidor';
  }
});
