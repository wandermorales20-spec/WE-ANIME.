import { Router } from 'express';
import {
  hashPassword,
  verifyPassword,
  verifyAgainstDummy,
  createSession,
  destroySession,
  setSessionCookie,
  clearSessionCookie,
  sessionMiddleware,
  requireUser,
  rateLimiter,
  sameOriginGuard,
} from '../auth.js';
import {
  buildAuthorizeUrl,
  exchangeCodeForIdToken,
  fetchGoogleIdentity,
  googleConfig,
  isGoogleConfigured,
  randomState,
  redirectUriFor,
  safeEqual,
} from '../google.js';
import {
  AVATAR_MAX_BYTES,
  AVATAR_MIN_BYTES,
  detectImageType,
  removeAvatarFile,
  saveAvatar,
} from '../avatars.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;
const DISPLAY_NAME_RE = /^[\p{L}\p{N} ._'’-]+$/u;
const OAUTH_STATE_COOKIE = 'we_anime_oauth_state';

/** Campos que solo el servidor puede escribir; se ignoran si llegan del navegador. */
const PROTECTED_FIELDS = [
  'role',
  'email',
  'id',
  'avatarUrl',
  'avatar_url',
  'provider',
  'emailVerified',
  'founderPending',
  'isFounder',
  'isAdmin',
  'isModerator',
  'badge',
  'password',
  'passwordHash',
  'password_hash',
  'googleSub',
  'google_sub',
  'createdAt',
];

const FAVORITE_SQL = `
  SELECT a.slug,
         a.title,
         a.year,
         a.poster_color_a AS colorA,
         a.poster_color_b AS colorB,
         a.poster_url,
         (SELECT COUNT(*) FROM seasons s WHERE s.anime_id = a.id) AS seasonCount,
         (SELECT COUNT(*) FROM episodes e JOIN seasons s2 ON s2.id = e.season_id
           WHERE s2.anime_id = a.id) AS episodeCount,
         (SELECT group_concat(g.name, ' · ') FROM anime_genres ag
            JOIN genres g ON g.id = ag.genre_id
           WHERE ag.anime_id = a.id) AS genres
    FROM favorites f
    JOIN animes a ON a.id = f.anime_id
   WHERE f.user_id = ? AND a.status = 'published'
   ORDER BY f.created_at DESC, a.title ASC
`;

const USER_COLUMNS = `id, email, display_name AS displayName, role, bio, avatar_url AS avatarUrl,
  provider, email_verified AS emailVerified, founder_pending AS founderPending,
  created_at AS createdAt, (password_hash <> '') AS hasPassword`;

/** Proyección pública de la cuenta: la insignia la decide el rol guardado en la base. */
function publicUser(user) {
  const role = user?.role ?? 'user';
  const isFounder = role === 'founder';
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role,
    isFounder,
    isAdmin: isFounder || role === 'admin',
    isModerator: role === 'moderator',
    badge: isFounder ? { id: 'founder', label: 'FOUNDER / CEO' } : null,
    bio: user.bio ?? '',
    avatarUrl: user.avatarUrl ?? null,
    provider: user.provider ?? 'password',
    emailVerified: user.emailVerified === 1 || user.emailVerified === true,
    hasPassword: Boolean(user.hasPassword),
    founderPending: Boolean(user.founderPending),
    createdAt: user.createdAt,
  };
}

function cardFromRow(row) {
  return {
    slug: row.slug,
    title: row.title,
    year: row.year,
    genres: row.genres ? String(row.genres).split(' · ') : [],
    poster: { colors: [row.colorA, row.colorB], url: row.poster_url || null },
    seasonCount: Number(row.seasonCount) || 0,
    episodeCount: Number(row.episodeCount) || 0,
  };
}

function parseCookies(header) {
  const jar = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      jar[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      jar[key] = part.slice(index + 1).trim();
    }
  }
  return jar;
}

function stateCookie(req, state, maxAge) {
  const parts = [
    `${OAUTH_STATE_COOKIE}=${encodeURIComponent(state)}`,
    'Path=/api/auth/google',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (req.secure || String(req.get('x-forwarded-proto') ?? '').includes('https')) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Rutas de cuentas, sesiones, perfil y favoritos del usuario autenticado.
 * @param {import('better-sqlite3').Database} db
 * @param {{avatarDir?: string, googleFetch?: typeof fetch}} [options]
 */
export default function authRouter(db, options = {}) {
  const router = Router();
  const session = sessionMiddleware(db);
  const loginLimit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 12 });
  const registerLimit = rateLimiter({ windowMs: 60 * 60 * 1000, max: 20 });
  const googleLimit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 40 });
  const avatarLimit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 20 });
  const ownerLimit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
  const fetchImpl = options.googleFetch ?? fetch;

  router.use('/auth', sameOriginGuard());
  router.use('/me', sameOriginGuard());
  router.use('/owner', sameOriginGuard());

  const selectUser = (id) => db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id);

  function audit({ userId = null, action, detail = null, ip = null }) {
    try {
      db.prepare('INSERT INTO auth_events (user_id, action, detail, ip) VALUES (?, ?, ?, ?)').run(
        userId,
        action,
        detail,
        ip
      );
    } catch {
      /* la auditoría nunca debe bloquear la petición */
    }
  }

  /**
   * Concede FOUNDER/OWNER solo si el correo del propietario está verificado por Google.
   * Con clave de activación configurada, la cuenta queda pendiente hasta confirmarla.
   */
  function applyOwnerPolicy(userId, config) {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return userId;
    const authorized = user.email === config.ownerEmail && Number(user.email_verified) === 1;
    if (!authorized || user.role === 'founder') return userId;

    if (config.setupKey) {
      db.prepare(
        "UPDATE users SET founder_pending = 1, updated_at = datetime('now') WHERE id = ?"
      ).run(userId);
      audit({
        userId,
        action: 'founder_pending',
        detail: 'correo verificado; falta la clave de activación',
      });
      return userId;
    }

    db.prepare(
      "UPDATE users SET role = 'founder', founder_pending = 0, updated_at = datetime('now') WHERE id = ? AND role <> 'founder'"
    ).run(userId);
    audit({ userId, action: 'founder_granted', detail: 'correo de Google verificado' });
    return userId;
  }

  /**
   * Marca como candidato a FOUNDER al correo autorizado cuando el servidor tiene una clave
   * de activación configurada. No concede el rol: la insignia se activa en /owner/activate
   * con la clave secreta del servidor.
   */
  function markOwnerPending(userId, email) {
    const config = googleConfig();
    if (!config.setupKey || email !== config.ownerEmail) return;
    db.prepare(
      "UPDATE users SET founder_pending = 1, updated_at = datetime('now') WHERE id = ? AND role <> 'founder'"
    ).run(userId);
  }

  /** Alta, vinculación o inicio de sesión a partir de la identidad de Google. */
  function upsertGoogleUser(identity, config) {
    const bySub = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(identity.sub);
    if (bySub) {
      db.prepare("UPDATE users SET email_verified = 1, updated_at = datetime('now') WHERE id = ?").run(
        bySub.id
      );
      return applyOwnerPolicy(bySub.id, config);
    }

    const byEmail = db.prepare('SELECT * FROM users WHERE email = ?').get(identity.email);
    if (byEmail) {
      // Vinculación segura: Google confirma el correo y solo se guarda el identificador.
      const provider = byEmail.password_hash ? 'linked' : 'google';
      db.prepare(
        `UPDATE users SET google_sub = ?, provider = ?, email_verified = 1, updated_at = datetime('now')
          WHERE id = ? AND (google_sub IS NULL OR google_sub = ?)`
      ).run(identity.sub, provider, byEmail.id, identity.sub);
      audit({ userId: byEmail.id, action: 'google_linked', detail: identity.email });
      return applyOwnerPolicy(byEmail.id, config);
    }

    const displayName = (identity.name || identity.email.split('@')[0] || 'Fan de WE ANIME').slice(
      0,
      40
    );
    const info = db
      .prepare(
        `INSERT INTO users (email, display_name, password_hash, role, provider, google_sub, email_verified)
         VALUES (?, ?, '', 'user', 'google', ?, 1)`
      )
      .run(identity.email, displayName, identity.sub);
    const userId = Number(info.lastInsertRowid);
    audit({ userId, action: 'google_registered', detail: identity.email });
    return applyOwnerPolicy(userId, config);
  }

  router.get('/auth/providers', (req, res) => {
    const config = googleConfig();
    res.json({ google: isGoogleConfigured(config), password: true });
  });

  router.get('/auth/me', session, (req, res) => {
    res.json({ user: req.user ? publicUser(req.user) : null });
  });

  router.get('/auth/google/start', googleLimit, (req, res) => {
    const config = googleConfig();
    if (!isGoogleConfigured(config)) {
      res.redirect(302, '/?google=error&reason=not_configured');
      return;
    }
    const state = randomState();
    res.append('Set-Cookie', stateCookie(req, state, 600));
    res.redirect(
      302,
      buildAuthorizeUrl({ config, redirectUri: redirectUriFor(req, config), state })
    );
  });

  router.get('/auth/google/callback', googleLimit, async (req, res) => {
    const config = googleConfig();
    const fail = (reason) => {
      res.append('Set-Cookie', stateCookie(req, '', 0));
      res.redirect(302, `/?google=error&reason=${encodeURIComponent(reason)}`);
    };

    if (!isGoogleConfigured(config)) return fail('not_configured');
    if (String(req.query.error ?? '')) return fail(String(req.query.error).slice(0, 40));

    const code = String(req.query.code ?? '');
    const state = String(req.query.state ?? '');
    const storedState = parseCookies(req.headers.cookie)[OAUTH_STATE_COOKIE] ?? '';
    if (!code || !state || !storedState || !safeEqual(state, storedState)) {
      return fail('invalid_state');
    }

    try {
      const redirectUri = redirectUriFor(req, config);
      const idToken = await exchangeCodeForIdToken({ fetchImpl, config, code, redirectUri });
      const identity = await fetchGoogleIdentity({
        fetchImpl,
        idToken,
        clientId: config.clientId,
      });
      const userId = upsertGoogleUser(identity, config);
      setSessionCookie(req, res, createSession(db, userId));
      res.append('Set-Cookie', stateCookie(req, '', 0));
      res.redirect(302, '/?google=ok');
    } catch (error) {
      audit({
        action: 'google_login_failed',
        detail: String(error?.message ?? 'error').slice(0, 120),
        ip: req.ip,
      });
      fail('verification_failed');
    }
  });

  router.post('/auth/register', registerLimit, (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const rawName = String(req.body?.displayName ?? '').trim();
    const displayName = rawName || email.split('@')[0] || 'Fan de WE ANIME';

    if (!EMAIL_RE.test(email) || email.length > 190) {
      res.status(400).json({
        error: 'invalid_email',
        message: 'Escribe un correo electrónico válido.',
      });
      return;
    }
    if (password.length < 8 || password.length > 200) {
      res.status(400).json({
        error: 'invalid_password',
        message: 'La contraseña debe tener entre 8 y 200 caracteres.',
      });
      return;
    }
    if (displayName.length < 2 || displayName.length > 40) {
      res.status(400).json({
        error: 'invalid_display_name',
        message: 'El nombre visible debe tener entre 2 y 40 caracteres.',
      });
      return;
    }
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      res.status(409).json({
        error: 'email_taken',
        message: 'Ese correo ya tiene una cuenta. Inicia sesión.',
      });
      return;
    }

    // El registro público SIEMPRE crea cuentas normales: el rol no depende de ser el primero
    // ni de ningún dato enviado por el navegador. Solo el propietario autorizado puede obtener
    // FOUNDER/CEO, y únicamente desde el servidor (ver /owner/activate).
    const info = db
      .prepare(
        `INSERT INTO users (email, display_name, password_hash, role, provider)
         VALUES (?, ?, ?, 'user', 'password')`
      )
      .run(email, displayName, hashPassword(password));
    const userId = Number(info.lastInsertRowid);
    markOwnerPending(userId, email);
    setSessionCookie(req, res, createSession(db, userId));
    audit({ userId, action: 'password_registered', detail: email, ip: req.ip });
    res.status(201).json({ user: publicUser(selectUser(userId)) });
  });

  router.post('/auth/login', loginLimit, (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);

    if (!row) {
      verifyAgainstDummy(password);
      res.status(401).json({
        error: 'invalid_credentials',
        message: 'Correo o contraseña incorrectos.',
      });
      return;
    }
    if (!row.password_hash) {
      verifyAgainstDummy(password);
      res.status(401).json({
        error: 'use_google',
        message: 'Esta cuenta se creó con Google. Usa «Continuar con Google».',
      });
      return;
    }
    if (!verifyPassword(password, row.password_hash)) {
      audit({ userId: row.id, action: 'login_failed', detail: 'contraseña incorrecta', ip: req.ip });
      res.status(401).json({
        error: 'invalid_credentials',
        message: 'Correo o contraseña incorrectos.',
      });
      return;
    }

    markOwnerPending(row.id, row.email);
    setSessionCookie(req, res, createSession(db, row.id));
    audit({ userId: row.id, action: 'login', detail: 'password', ip: req.ip });
    res.json({ user: publicUser(selectUser(row.id)) });
  });

  router.post('/auth/logout', session, (req, res) => {
    if (req.user) audit({ userId: req.user.id, action: 'logout', ip: req.ip });
    destroySession(db, req.sessionToken);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.patch('/me', session, requireUser, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const blocked = PROTECTED_FIELDS.filter((field) => field in body);
    const updates = [];
    const values = [];

    if (body.displayName !== undefined) {
      const displayName = String(body.displayName).trim().replace(/\s+/g, ' ');
      if (displayName.length < 2 || displayName.length > 40) {
        res.status(400).json({
          error: 'invalid_display_name',
          message: 'El nombre visible debe tener entre 2 y 40 caracteres.',
        });
        return;
      }
      if (!DISPLAY_NAME_RE.test(displayName)) {
        res.status(400).json({
          error: 'invalid_display_name',
          message: 'El nombre solo admite letras, números, espacios y . _ -',
        });
        return;
      }
      updates.push('display_name = ?');
      values.push(displayName);
    }

    if (body.bio !== undefined) {
      const bio = String(body.bio).replace(/\s+/g, ' ').trim();
      if (bio.length > 280) {
        res.status(400).json({
          error: 'invalid_bio',
          message: 'La descripción no puede superar los 280 caracteres.',
        });
        return;
      }
      updates.push('bio = ?');
      values.push(bio);
    }

    if (!updates.length) {
      res.status(400).json({
        error: blocked.length ? 'protected_fields' : 'nothing_to_update',
        message: blocked.length
          ? 'Los campos de rol o identidad solo los modifica el servidor.'
          : 'No hay cambios válidos para guardar.',
        ignoredFields: blocked,
      });
      return;
    }

    values.push(req.user.id);
    db.prepare(
      `UPDATE users SET ${updates.join(', ')}, updated_at = datetime('now') WHERE id = ?`
    ).run(...values);
    if (blocked.length) {
      audit({
        userId: req.user.id,
        action: 'profile_protected_fields_ignored',
        detail: blocked.join(','),
        ip: req.ip,
      });
    }
    audit({ userId: req.user.id, action: 'profile_updated', ip: req.ip });
    res.json({ user: publicUser(selectUser(req.user.id)), ignoredFields: blocked });
  });

  router.post('/me/avatar', session, requireUser, avatarLimit, (req, res) => {
    const buffer = Buffer.isBuffer(req.body) ? req.body : null;
    if (!buffer || !buffer.length) {
      res.status(415).json({
        error: 'unsupported_media_type',
        message: 'Envía la imagen como cuerpo binario con tipo image/png, image/jpeg o image/webp.',
      });
      return;
    }
    if (buffer.length > AVATAR_MAX_BYTES) {
      res.status(413).json({
        error: 'file_too_large',
        message: 'La imagen no puede superar los 2 MB.',
      });
      return;
    }
    if (buffer.length < AVATAR_MIN_BYTES) {
      res.status(400).json({ error: 'invalid_image', message: 'La imagen está vacía o dañada.' });
      return;
    }
    const type = detectImageType(buffer);
    if (!type) {
      res.status(415).json({
        error: 'invalid_image',
        message: 'El archivo no es una imagen PNG, JPEG o WebP válida.',
      });
      return;
    }

    const previous = req.user.avatarUrl;
    const saved = saveAvatar({ dir: options.avatarDir, userId: req.user.id, buffer, type });
    db.prepare("UPDATE users SET avatar_url = ?, updated_at = datetime('now') WHERE id = ?").run(
      saved.url,
      req.user.id
    );
    if (previous) removeAvatarFile(options.avatarDir, previous);
    audit({ userId: req.user.id, action: 'avatar_updated', detail: saved.name, ip: req.ip });
    res.status(201).json({ user: publicUser(selectUser(req.user.id)) });
  });

  router.delete('/me/avatar', session, requireUser, (req, res) => {
    const previous = req.user.avatarUrl;
    db.prepare(
      "UPDATE users SET avatar_url = NULL, updated_at = datetime('now') WHERE id = ?"
    ).run(req.user.id);
    if (previous) removeAvatarFile(options.avatarDir, previous);
    audit({ userId: req.user.id, action: 'avatar_removed', ip: req.ip });
    res.json({ user: publicUser(selectUser(req.user.id)) });
  });

  router.post('/owner/activate', session, requireUser, ownerLimit, (req, res) => {
    const config = googleConfig();
    if (!config.setupKey) {
      res.status(400).json({
        error: 'owner_activation_disabled',
        message: 'La clave de activación del propietario no está configurada en el servidor.',
      });
      return;
    }
    // La autorización se basa en el correo configurado en el servidor y en la clave secreta:
    // nunca en datos que el navegador pueda enviar. Una cuenta con contraseña también puede
    // activar la insignia, porque la clave de activación demuestra autorización del servidor.
    if (req.user.email !== config.ownerEmail) {
      audit({
        userId: req.user.id,
        action: 'founder_activation_denied',
        detail: req.user.email,
        ip: req.ip,
      });
      res.status(403).json({
        error: 'forbidden',
        message: 'Esta cuenta no está autorizada como propietario de WE ANIME.',
      });
      return;
    }
    if (!safeEqual(String(req.body?.key ?? ''), config.setupKey)) {
      audit({ userId: req.user.id, action: 'founder_activation_bad_key', ip: req.ip });
      res.status(403).json({ error: 'invalid_key', message: 'La clave de activación no es válida.' });
      return;
    }

    db.prepare(
      "UPDATE users SET role = 'founder', founder_pending = 0, updated_at = datetime('now') WHERE id = ?"
    ).run(req.user.id);
    audit({ userId: req.user.id, action: 'founder_granted', detail: 'clave de activación', ip: req.ip });
    res.json({ user: publicUser(selectUser(req.user.id)) });
  });

  router.get('/me/favorites', session, requireUser, (req, res) => {
    const rows = db.prepare(FAVORITE_SQL).all(req.user.id);
    res.json({ items: rows.map(cardFromRow) });
  });

  router.put('/me/favorites/:slug', session, requireUser, (req, res) => {
    const anime = db
      .prepare("SELECT id FROM animes WHERE slug = ? AND status = 'published'")
      .get(req.params.slug);
    if (!anime) {
      res.status(404).json({ error: 'not_found', message: 'Ese título no existe en el catálogo.' });
      return;
    }
    db.prepare('INSERT OR IGNORE INTO favorites (user_id, anime_id) VALUES (?, ?)').run(
      req.user.id,
      anime.id
    );
    res.json({ ok: true, slug: req.params.slug, saved: true });
  });

  router.delete('/me/favorites/:slug', session, requireUser, (req, res) => {
    const anime = db.prepare('SELECT id FROM animes WHERE slug = ?').get(req.params.slug);
    if (anime) {
      db.prepare('DELETE FROM favorites WHERE user_id = ? AND anime_id = ?').run(
        req.user.id,
        anime.id
      );
    }
    res.json({ ok: true, slug: req.params.slug, saved: false });
  });

  router.post('/me/favorites/sync', session, requireUser, (req, res) => {
    const slugs = Array.isArray(req.body?.slugs) ? req.body.slugs.slice(0, 200) : [];
    const find = db.prepare("SELECT id FROM animes WHERE slug = ? AND status = 'published'");
    const insert = db.prepare('INSERT OR IGNORE INTO favorites (user_id, anime_id) VALUES (?, ?)');
    let added = 0;

    const run = db.transaction(() => {
      for (const slug of slugs) {
        if (typeof slug !== 'string' || slug.length > 120) continue;
        const anime = find.get(slug);
        if (!anime) continue;
        const info = insert.run(req.user.id, anime.id);
        if (info.changes > 0) added += 1;
      }
    });
    run();

    res.json({ ok: true, added });
  });

  return router;
}
