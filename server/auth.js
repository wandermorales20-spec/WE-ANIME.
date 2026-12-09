import crypto from 'node:crypto';

export const SESSION_COOKIE = 'we_anime_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex');

/** Cifra una contraseña con scrypt y una sal aleatoria por usuario. */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt}$${derived.toString('hex')}`;
}

/** Compara una contraseña con el hash almacenado en tiempo constante. */
export function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, salt, hash] = String(stored ?? '').split('$');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'hex');
    if (!expected.length) return false;
    const derived = crypto.scryptSync(String(password), salt, expected.length, {
      N: Number(N),
      r: Number(r),
      p: Number(p),
    });
    return expected.length === derived.length && crypto.timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

const DUMMY_HASH = hashPassword('we-anime-dummy-password-for-timing');

/** Gasta el mismo tiempo que una verificación real cuando el correo no existe. */
export function verifyAgainstDummy(password) {
  verifyPassword(password, DUMMY_HASH);
  return false;
}

export function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
  db.prepare('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, ?)').run(
    userId,
    sha256(token),
    expiresAt
  );
  return { token, expiresAt };
}

export function findSessionUser(db, token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.display_name AS displayName, u.role, u.bio,
              u.avatar_url AS avatarUrl, u.provider, u.email_verified AS emailVerified,
              u.founder_pending AS founderPending, u.created_at AS createdAt,
              (u.password_hash <> '') AS hasPassword,
              s.expires_at AS expiresAt
         FROM sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?`
    )
    .get(sha256(token));
  if (!row) return null;
  if (row.expiresAt <= new Date().toISOString()) {
    destroySession(db, token);
    return null;
  }
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    bio: row.bio ?? '',
    avatarUrl: row.avatarUrl ?? null,
    provider: row.provider ?? 'password',
    emailVerified: row.emailVerified === 1,
    founderPending: row.founderPending === 1,
    hasPassword: Boolean(row.hasPassword),
    createdAt: row.createdAt,
  };
}

export function destroySession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    const value = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

function isSecureRequest(req) {
  if (req.secure) return true;
  const forwarded = String(req.get('x-forwarded-proto') ?? '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return forwarded === 'https';
}

export function setSessionCookie(req, res, session) {
  const parts = [
    `${SESSION_COOKIE}=${session.token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Expires=${new Date(session.expiresAt).toUTCString()}`,
  ];
  if (isSecureRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req, res) {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (isSecureRequest(req)) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

/** Adjunta req.user y req.sessionToken a partir de la cookie de sesión. */
export function sessionMiddleware(db) {
  return (req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    req.sessionToken = cookies[SESSION_COOKIE] ?? null;
    req.user = findSessionUser(db, req.sessionToken);
    next();
  };
}

export function requireUser(req, res, next) {
  if (!req.user) {
    res.status(401).json({
      error: 'unauthorized',
      message: 'Necesitas iniciar sesión para hacer esto.',
    });
    return;
  }
  next();
}

/** Exige que la sesión tenga uno de los roles indicados (siempre comprobado en el servidor). */
export function requireRole(...roles) {
  const allowed = new Set(roles);
  return (req, res, next) => {
    if (!req.user) {
      res.status(401).json({ error: 'unauthorized', message: 'Necesitas iniciar sesión.' });
      return;
    }
    if (!allowed.has(req.user.role)) {
      res
        .status(403)
        .json({ error: 'forbidden', message: 'Esta acción requiere permisos de administración.' });
      return;
    }
    next();
  };
}

/** Administración completa: el propietario (founder) y los administradores. */
export const requireAdmin = requireRole('admin', 'founder');

/** Personal con acceso al panel: incluye moderadores (solo reportes). */
export const requireStaff = requireRole('admin', 'founder', 'moderator');

/** Limita intentos por IP para frenar ataques de fuerza bruta. */
export function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = String(req.ip ?? 'unknown');
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      if (hits.size > 5000) {
        for (const [id, value] of hits) if (value.resetAt <= now) hits.delete(id);
      }
      hits.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    entry.count += 1;
    if (entry.count > max) {
      res.status(429).json({
        error: 'too_many_requests',
        message: 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.',
      });
      return;
    }
    next();
  };
}

/** Rechaza escrituras enviadas desde otro origen (defensa CSRF adicional). */
export function sameOriginGuard() {
  return (req, res, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      next();
      return;
    }
    const origin = req.get('origin');
    if (!origin) {
      next();
      return;
    }
    let host = '';
    try {
      host = new URL(origin).host;
    } catch {
      host = '';
    }
    if (host && host !== req.get('host')) {
      res.status(403).json({ error: 'forbidden_origin', message: 'Origen no permitido.' });
      return;
    }
    next();
  };
}
