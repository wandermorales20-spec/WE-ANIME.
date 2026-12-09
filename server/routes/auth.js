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

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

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

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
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

const USER_COLUMNS =
  'id, email, display_name AS displayName, role, created_at AS createdAt';

/**
 * Rutas de cuentas, sesiones y favoritos del usuario autenticado.
 * @param {import('better-sqlite3').Database} db
 */
export default function authRouter(db) {
  const router = Router();
  const session = sessionMiddleware(db);
  const loginLimit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 12 });
  const registerLimit = rateLimiter({ windowMs: 60 * 60 * 1000, max: 20 });

  router.use('/auth', sameOriginGuard());
  router.use('/me', sameOriginGuard());

  router.get('/auth/me', session, (req, res) => {
    res.json({ user: req.user ? publicUser(req.user) : null });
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

    // El primer usuario registrado administra la instalación; los demás son usuarios normales.
    const userCount = Number(db.prepare('SELECT COUNT(*) AS count FROM users').get().count) || 0;
    const role = userCount === 0 ? 'admin' : 'user';
    const info = db
      .prepare('INSERT INTO users (email, display_name, password_hash, role) VALUES (?, ?, ?, ?)')
      .run(email, displayName, hashPassword(password), role);
    const userId = Number(info.lastInsertRowid);
    setSessionCookie(req, res, createSession(db, userId));
    const user = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(userId);
    res.status(201).json({ user: publicUser(user) });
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
    if (!verifyPassword(password, row.password_hash)) {
      res.status(401).json({
        error: 'invalid_credentials',
        message: 'Correo o contraseña incorrectos.',
      });
      return;
    }

    setSessionCookie(req, res, createSession(db, row.id));
    res.json({
      user: publicUser({
        id: row.id,
        email: row.email,
        displayName: row.display_name,
        role: row.role,
        createdAt: row.created_at,
      }),
    });
  });

  router.post('/auth/logout', session, (req, res) => {
    destroySession(db, req.sessionToken);
    clearSessionCookie(req, res);
    res.json({ ok: true });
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
