import { Router } from 'express';
import {
  sessionMiddleware,
  requireUser,
  requireAdmin,
  requireStaff,
  sameOriginGuard,
} from '../auth.js';

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUSES = new Set(['draft', 'published', 'hidden']);
const REPORT_STATUSES = new Set(['open', 'in_review', 'closed']);
// El rol 'founder' nunca se asigna desde el panel: solo el servidor lo concede al propietario verificado.
const MANAGEABLE_ROLES = new Set(['user', 'moderator', 'admin']);

const USER_SELECT = `
  SELECT id, email, display_name AS displayName, role, bio, avatar_url AS avatarUrl,
         provider, email_verified AS emailVerified, founder_pending AS founderPending,
         created_at AS createdAt, updated_at AS updatedAt, (password_hash <> '') AS hasPassword
    FROM users
`;

const slugify = (value) =>
  String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 90);

const isHttpUrl = (value) => /^https?:\/\/[^\s]+$/i.test(value);
const toInt = (value, fallback = null) => {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

function fail(res, status, error, message) {
  res.status(status).json({ error, message });
}

/**
 * API del panel de administración. Todos los endpoints exigen sesión con rol admin.
 * @param {import('better-sqlite3').Database} db
 */
export default function adminRouter(db) {
  const router = Router();
  const session = sessionMiddleware(db);

  const serializeAdminUser = (row) => ({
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
    badge: row.role === 'founder' ? 'FOUNDER / CEO' : null,
    createdAt: row.createdAt,
  });

  // Moderación de reportes: accesible a administradores, propietario y moderadores.
  // Se registra antes del guard de administración para que los moderadores puedan usarla.
  router.get('/admin/reports', session, requireUser, requireStaff, sameOriginGuard(), (req, res) => {
    const rows = db
      .prepare(
        `SELECT r.id, r.anime_slug AS animeSlug, r.episode_number AS episodeNumber, r.device,
                r.message, r.status, r.created_at AS createdAt, u.email AS userEmail
           FROM support_reports r
           LEFT JOIN users u ON u.id = r.user_id
          ORDER BY r.created_at DESC
          LIMIT 100`
      )
      .all();
    res.json({ items: rows });
  });

  router.patch('/admin/reports/:id', session, requireUser, requireStaff, sameOriginGuard(), (req, res) => {
    const status = String(req.body?.status ?? '');
    if (!REPORT_STATUSES.has(status)) {
      return fail(res, 400, 'invalid_status', 'Estado de reporte no válido.');
    }
    const info = db
      .prepare('UPDATE support_reports SET status = ? WHERE id = ?')
      .run(status, toInt(req.params.id));
    if (!info.changes) return fail(res, 404, 'not_found', 'Ese reporte no existe.');
    res.json({ ok: true });
  });

  router.use('/admin', session, requireUser, requireAdmin, sameOriginGuard());

  const animeBySlug = (slug) =>
    db
      .prepare(
        `SELECT a.*, 
                (SELECT COUNT(*) FROM seasons s WHERE s.anime_id = a.id) AS seasonCount,
                (SELECT COUNT(*) FROM episodes e JOIN seasons s2 ON s2.id = e.season_id
                  WHERE s2.anime_id = a.id) AS episodeCount,
                (SELECT COUNT(*) FROM episodes e2 JOIN seasons s3 ON s3.id = e2.season_id
                  WHERE s3.anime_id = a.id AND e2.video_url IS NOT NULL) AS videoCount
           FROM animes a WHERE a.slug = ?`
      )
      .get(slug);

  const serializeAdminAnime = (row) => ({
    slug: row.slug,
    title: row.title,
    originalTitle: row.original_title,
    synopsis: row.synopsis,
    year: row.year,
    type: row.type,
    ageRating: row.age_rating,
    studio: row.studio,
    status: row.status,
    featured: row.featured === 1,
    poster: { colors: [row.poster_color_a, row.poster_color_b], url: row.poster_url || null },
    seasonCount: Number(row.seasonCount) || 0,
    episodeCount: Number(row.episodeCount) || 0,
    videoCount: Number(row.videoCount) || 0,
    updatedAt: row.updated_at,
  });

  router.get('/admin/summary', (req, res) => {
    const one = (sql) => Number(db.prepare(sql).get().count) || 0;
    res.json({
      animes: one("SELECT COUNT(*) AS count FROM animes"),
      published: one("SELECT COUNT(*) AS count FROM animes WHERE status = 'published'"),
      drafts: one("SELECT COUNT(*) AS count FROM animes WHERE status <> 'published'"),
      seasons: one('SELECT COUNT(*) AS count FROM seasons'),
      episodes: one('SELECT COUNT(*) AS count FROM episodes'),
      episodesWithVideo: one('SELECT COUNT(*) AS count FROM episodes WHERE video_url IS NOT NULL'),
      users: one('SELECT COUNT(*) AS count FROM users'),
      admins: one("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'"),
      moderators: one("SELECT COUNT(*) AS count FROM users WHERE role = 'moderator'"),
      founders: one("SELECT COUNT(*) AS count FROM users WHERE role = 'founder'"),
      favorites: one('SELECT COUNT(*) AS count FROM favorites'),
      progress: one('SELECT COUNT(*) AS count FROM watch_progress'),
      openReports: one("SELECT COUNT(*) AS count FROM support_reports WHERE status <> 'closed'"),
    });
  });

  // Administración de usuarios y moderadores. El propietario se gestiona solo en el servidor.
  router.get('/admin/users', (req, res) => {
    const rows = db
      .prepare(
        `${USER_SELECT}
          ORDER BY CASE role WHEN 'founder' THEN 0 WHEN 'admin' THEN 1 WHEN 'moderator' THEN 2 ELSE 3 END,
                   display_name COLLATE NOCASE`
      )
      .all();
    res.json({ items: rows.map(serializeAdminUser), roles: ['user', 'moderator', 'admin', 'founder'] });
  });

  router.patch('/admin/users/:id', (req, res) => {
    const id = toInt(req.params.id);
    const role = String(req.body?.role ?? '').trim();
    const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(id);
    if (!target) return fail(res, 404, 'not_found', 'Ese usuario no existe.');
    if (role === 'founder') {
      return fail(
        res,
        403,
        'forbidden_role',
        'El rol FOUNDER/OWNER solo lo concede el servidor al propietario verificado.'
      );
    }
    if (!MANAGEABLE_ROLES.has(role)) return fail(res, 400, 'invalid_role', 'Rol no válido.');
    if (target.role === 'founder') {
      return fail(res, 403, 'forbidden', 'La cuenta del propietario no se puede modificar.');
    }
    const info = db
      .prepare(
        "UPDATE users SET role = ?, updated_at = datetime('now') WHERE id = ? AND role <> 'founder'"
      )
      .run(role, id);
    if (!info.changes) return fail(res, 403, 'forbidden', 'La cuenta del propietario no se puede modificar.');
    db.prepare('INSERT INTO auth_events (user_id, action, detail, ip) VALUES (?, ?, ?, ?)').run(
      id,
      'role_changed',
      `por admin #${req.user.id}: ${target.role} -> ${role}`,
      req.ip ?? null
    );
    res.json({ user: serializeAdminUser(db.prepare(`${USER_SELECT} WHERE id = ?`).get(id)) });
  });

  router.delete('/admin/users/:id', (req, res) => {
    const id = toInt(req.params.id);
    const target = db
      .prepare('SELECT id, role, email FROM users WHERE id = ?')
      .get(id);
    if (!target) return fail(res, 404, 'not_found', 'Ese usuario no existe.');
    if (target.role === 'founder') {
      return fail(res, 403, 'forbidden', 'La cuenta del propietario no se puede eliminar.');
    }
    if (target.id === req.user.id) {
      return fail(
        res,
        400,
        'self_delete',
        'No puedes eliminar tu propia cuenta desde el panel.'
      );
    }
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    db.prepare('DELETE FROM users WHERE id = ? AND role <> \'founder\'').run(id);
    db.prepare('INSERT INTO auth_events (user_id, action, detail, ip) VALUES (?, ?, ?, ?)').run(
      req.user.id,
      'user_deleted',
      `${target.email} (por admin #${req.user.id})`,
      req.ip ?? null
    );
    res.json({ deleted: id });
  });

  router.get('/admin/audit', (req, res) => {
    const rows = db
      .prepare(
        `SELECT e.id, e.action, e.detail, e.created_at AS createdAt, u.email AS userEmail
           FROM auth_events e
           LEFT JOIN users u ON u.id = e.user_id
          ORDER BY e.id DESC
          LIMIT 100`
      )
      .all();
    res.json({ items: rows });
  });

  router.get('/admin/animes', (req, res) => {
    const rows = db
      .prepare(
        `SELECT a.*, 
                (SELECT COUNT(*) FROM seasons s WHERE s.anime_id = a.id) AS seasonCount,
                (SELECT COUNT(*) FROM episodes e JOIN seasons s2 ON s2.id = e.season_id
                  WHERE s2.anime_id = a.id) AS episodeCount,
                (SELECT COUNT(*) FROM episodes e2 JOIN seasons s3 ON s3.id = e2.season_id
                  WHERE s3.anime_id = a.id AND e2.video_url IS NOT NULL) AS videoCount
           FROM animes a
          ORDER BY a.title COLLATE NOCASE`
      )
      .all();
    res.json({ items: rows.map(serializeAdminAnime) });
  });

  router.get('/admin/animes/:slug/seasons', (req, res) => {
    const anime = animeBySlug(req.params.slug);
    if (!anime) return fail(res, 404, 'not_found', 'Ese título no existe.');

    const seasons = db
      .prepare('SELECT id, number, title FROM seasons WHERE anime_id = ? ORDER BY number')
      .all(anime.id);
    const episodes = db
      .prepare(
        `SELECT e.id, e.number, e.title, e.video_url AS videoUrl, e.published,
                e.duration_seconds AS durationSeconds, s.number AS seasonNumber
           FROM episodes e
           JOIN seasons s ON s.id = e.season_id
          WHERE s.anime_id = ?
          ORDER BY s.number, e.number`
      )
      .all(anime.id);

    res.json({
      anime: serializeAdminAnime(anime),
      seasons: seasons.map((season) => ({
        id: season.id,
        number: season.number,
        title: season.title,
      })),
      episodes: episodes.map((episode) => ({
        id: episode.id,
        number: episode.number,
        title: episode.title,
        seasonNumber: episode.seasonNumber,
        videoUrl: episode.videoUrl || null,
        published: episode.published === 1,
        durationSeconds: episode.durationSeconds,
      })),
    });
  });

  router.post('/admin/animes', (req, res) => {
    const body = req.body ?? {};
    const title = String(body.title ?? '').trim();
    if (title.length < 2 || title.length > 160) {
      return fail(res, 400, 'invalid_title', 'El título debe tener entre 2 y 160 caracteres.');
    }
    const slug = body.slug ? slugify(body.slug) : slugify(title);
    if (!slug || !SLUG_RE.test(slug)) {
      return fail(res, 400, 'invalid_slug', 'No se pudo generar una URL válida para ese título.');
    }
    if (db.prepare('SELECT id FROM animes WHERE slug = ?').get(slug)) {
      return fail(res, 409, 'slug_taken', 'Ya existe un título con esa URL.');
    }
    const status = STATUSES.has(body.status) ? body.status : 'draft';
    const year = body.year === undefined || body.year === null || body.year === '' ? null : toInt(body.year);
    if (year !== null && (year < 1950 || year > 2100)) {
      return fail(res, 400, 'invalid_year', 'El año debe estar entre 1950 y 2100.');
    }

    const info = db
      .prepare(
        `INSERT INTO animes (slug, title, original_title, synopsis, year, type, age_rating, studio,
                             status, poster_color_a, poster_color_b, poster_url, featured)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        slug,
        title,
        body.originalTitle ? String(body.originalTitle).trim().slice(0, 160) : null,
        String(body.synopsis ?? '').trim().slice(0, 4000),
        year,
        String(body.type ?? 'TV').trim().slice(0, 20) || 'TV',
        body.ageRating ? String(body.ageRating).trim().slice(0, 12) : null,
        body.studio ? String(body.studio).trim().slice(0, 80) : null,
        status,
        String(body.posterColorA ?? '#1f2a44').slice(0, 9),
        String(body.posterColorB ?? '#0b1020').slice(0, 9),
        body.posterUrl && isHttpUrl(String(body.posterUrl)) ? String(body.posterUrl) : null,
        body.featured ? 1 : 0
      );

    const animeId = Number(info.lastInsertRowid);
    const genres = Array.isArray(body.genres) ? body.genres.slice(0, 8) : [];
    const findGenre = db.prepare('SELECT id FROM genres WHERE slug = ? OR name = ? COLLATE NOCASE');
    const insertGenre = db.prepare('INSERT INTO genres (slug, name) VALUES (?, ?)');
    const linkGenre = db.prepare('INSERT OR IGNORE INTO anime_genres (anime_id, genre_id) VALUES (?, ?)');
    for (const raw of genres) {
      const name = String(raw ?? '').trim().slice(0, 40);
      if (!name) continue;
      const genreSlug = slugify(name);
      if (!genreSlug) continue;
      let genre = findGenre.get(genreSlug, name);
      if (!genre) {
        const created = insertGenre.run(genreSlug, name);
        genre = { id: Number(created.lastInsertRowid) };
      }
      linkGenre.run(animeId, genre.id);
    }

    res.status(201).json({ anime: serializeAdminAnime(animeBySlug(slug)) });
  });

  router.patch('/admin/animes/:slug', (req, res) => {
    const anime = animeBySlug(req.params.slug);
    if (!anime) return fail(res, 404, 'not_found', 'Ese título no existe.');

    const body = req.body ?? {};
    const updates = [];
    const values = [];
    const push = (column, value) => {
      updates.push(`${column} = ?`);
      values.push(value);
    };

    if (body.status !== undefined) {
      if (!STATUSES.has(body.status)) {
        return fail(res, 400, 'invalid_status', 'Estado no válido.');
      }
      push('status', body.status);
    }
    if (body.featured !== undefined) push('featured', body.featured ? 1 : 0);
    if (body.title !== undefined) {
      const title = String(body.title).trim();
      if (title.length < 2 || title.length > 160) {
        return fail(res, 400, 'invalid_title', 'El título debe tener entre 2 y 160 caracteres.');
      }
      push('title', title);
    }
    if (body.synopsis !== undefined) push('synopsis', String(body.synopsis).trim().slice(0, 4000));
    if (body.year !== undefined) {
      const year = body.year === null || body.year === '' ? null : toInt(body.year);
      if (year !== null && (year < 1950 || year > 2100)) {
        return fail(res, 400, 'invalid_year', 'El año debe estar entre 1950 y 2100.');
      }
      push('year', year);
    }
    if (body.posterUrl !== undefined) {
      const url = String(body.posterUrl ?? '').trim();
      if (url && !isHttpUrl(url)) {
        return fail(res, 400, 'invalid_url', 'El póster debe ser una URL http(s).');
      }
      push('poster_url', url || null);
    }

    if (!updates.length) return fail(res, 400, 'nothing_to_update', 'No hay cambios que guardar.');

    updates.push("updated_at = datetime('now')");
    values.push(anime.id);
    db.prepare(`UPDATE animes SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    res.json({ anime: serializeAdminAnime(animeBySlug(req.params.slug)) });
  });

  router.post('/admin/animes/:slug/seasons', (req, res) => {
    const anime = animeBySlug(req.params.slug);
    if (!anime) return fail(res, 404, 'not_found', 'Ese título no existe.');

    const next = db
      .prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM seasons WHERE anime_id = ?')
      .get(anime.id).next;
    const number = toInt(req.body?.number, next) ?? next;
    if (number < 1 || number > 100) {
      return fail(res, 400, 'invalid_number', 'El número de temporada debe estar entre 1 y 100.');
    }
    if (db.prepare('SELECT id FROM seasons WHERE anime_id = ? AND number = ?').get(anime.id, number)) {
      return fail(res, 409, 'season_exists', 'Esa temporada ya existe.');
    }
    const title = String(req.body?.title ?? `Temporada ${number}`).trim().slice(0, 120);
    const info = db
      .prepare('INSERT INTO seasons (anime_id, number, title) VALUES (?, ?, ?)')
      .run(anime.id, number, title);
    res.status(201).json({ season: { id: Number(info.lastInsertRowid), number, title } });
  });

  router.post('/admin/seasons/:seasonId/episodes', (req, res) => {
    const season = db
      .prepare(
        `SELECT s.id, s.number, s.anime_id AS animeId, a.slug
           FROM seasons s JOIN animes a ON a.id = s.anime_id
          WHERE s.id = ?`
      )
      .get(toInt(req.params.seasonId));
    if (!season) return fail(res, 404, 'not_found', 'Esa temporada no existe.');

    const body = req.body ?? {};
    const next = db
      .prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM episodes WHERE season_id = ?')
      .get(season.id).next;
    const number = toInt(body.number, next) ?? next;
    if (number < 1 || number > 5000) {
      return fail(res, 400, 'invalid_number', 'El número de episodio debe estar entre 1 y 5000.');
    }
    const title = String(body.title ?? '').trim() || `Episodio ${number}`;
    const videoUrl = String(body.videoUrl ?? '').trim();
    if (videoUrl && !isHttpUrl(videoUrl)) {
      return fail(
        res,
        400,
        'invalid_video_url',
        'El vídeo debe ser una URL http(s) de material con distribución autorizada.'
      );
    }
    const duration = body.durationSeconds === undefined ? null : toInt(body.durationSeconds, null);
    if (duration !== null && (duration < 30 || duration > 40000)) {
      return fail(res, 400, 'invalid_duration', 'La duración debe estar entre 30 y 40000 segundos.');
    }

    const existing = db
      .prepare('SELECT id FROM episodes WHERE season_id = ? AND number = ?')
      .get(season.id, number);
    if (existing) {
      return fail(res, 409, 'episode_exists', 'Ese número de episodio ya existe en la temporada.');
    }

    const info = db
      .prepare(
        `INSERT INTO episodes (season_id, number, title, synopsis, duration_seconds, video_url, published)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        season.id,
        number,
        title.slice(0, 160),
        body.synopsis ? String(body.synopsis).trim().slice(0, 2000) : null,
        duration,
        videoUrl || null,
        body.published === false ? 0 : 1
      );
    db.prepare("UPDATE animes SET updated_at = datetime('now') WHERE id = ?").run(season.animeId);

    res.status(201).json({
      episode: {
        id: Number(info.lastInsertRowid),
        number,
        title,
        seasonNumber: season.number,
        videoUrl: videoUrl || null,
        published: body.published !== false,
        durationSeconds: duration,
      },
    });
  });

  router.patch('/admin/episodes/:id', (req, res) => {
    const episode = db
      .prepare(
        `SELECT e.id, e.season_id AS seasonId FROM episodes e WHERE e.id = ?`
      )
      .get(toInt(req.params.id));
    if (!episode) return fail(res, 404, 'not_found', 'Ese episodio no existe.');

    const body = req.body ?? {};
    const updates = [];
    const values = [];
    const push = (column, value) => {
      updates.push(`${column} = ?`);
      values.push(value);
    };

    if (body.videoUrl !== undefined) {
      const url = String(body.videoUrl ?? '').trim();
      if (url && !isHttpUrl(url)) {
        return fail(res, 400, 'invalid_video_url', 'El vídeo debe ser una URL http(s).');
      }
      push('video_url', url || null);
    }
    if (body.published !== undefined) push('published', body.published ? 1 : 0);
    if (body.title !== undefined) push('title', String(body.title).trim().slice(0, 160));
    if (body.durationSeconds !== undefined) {
      const duration = body.durationSeconds === null ? null : toInt(body.durationSeconds, null);
      if (duration !== null && (duration < 30 || duration > 40000)) {
        return fail(res, 400, 'invalid_duration', 'La duración debe estar entre 30 y 40000 segundos.');
      }
      push('duration_seconds', duration);
    }
    if (!updates.length) return fail(res, 400, 'nothing_to_update', 'No hay cambios que guardar.');

    values.push(episode.id);
    db.prepare(`UPDATE episodes SET ${updates.join(', ')} WHERE id = ?`).run(...values);
    const row = db
      .prepare(
        `SELECT e.id, e.number, e.title, e.video_url AS videoUrl, e.published,
                e.duration_seconds AS durationSeconds, s.number AS seasonNumber
           FROM episodes e JOIN seasons s ON s.id = e.season_id
          WHERE e.id = ?`
      )
      .get(episode.id);
    res.json({
      episode: {
        id: row.id,
        number: row.number,
        title: row.title,
        seasonNumber: row.seasonNumber,
        videoUrl: row.videoUrl || null,
        published: row.published === 1,
        durationSeconds: row.durationSeconds,
      },
    });
  });

  router.delete('/admin/episodes/:id', (req, res) => {
    const info = db.prepare('DELETE FROM episodes WHERE id = ?').run(toInt(req.params.id));
    if (!info.changes) return fail(res, 404, 'not_found', 'Ese episodio no existe.');
    res.json({ ok: true });
  });

  return router;
}
