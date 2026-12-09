import { Router } from 'express';
import { sessionMiddleware, requireUser, sameOriginGuard } from '../auth.js';

const CONTINUE_SQL = `
  SELECT w.episode_id AS episodeId,
         w.position_seconds AS positionSeconds,
         w.duration_seconds AS durationSeconds,
         w.completed,
         w.updated_at AS updatedAt,
         e.number AS episodeNumber,
         e.title AS episodeTitle,
         e.video_url AS videoUrl,
         s.number AS seasonNumber,
         a.slug AS animeSlug,
         a.id AS animeId,
         a.title AS animeTitle,
         a.poster_color_a AS colorA,
         a.poster_color_b AS colorB,
         a.poster_url AS posterUrl
    FROM watch_progress w
    JOIN episodes e ON e.id = w.episode_id
    JOIN seasons s ON s.id = e.season_id
    JOIN animes a ON a.id = s.anime_id
   WHERE w.user_id = ? AND a.status = 'published'
   ORDER BY w.updated_at DESC
`;

function mapContinueRow(row) {
  return {
    episodeId: row.episodeId,
    episodeNumber: row.episodeNumber,
    episodeTitle: row.episodeTitle,
    seasonNumber: row.seasonNumber,
    positionSeconds: Number(row.positionSeconds) || 0,
    durationSeconds: row.durationSeconds === null ? null : Number(row.durationSeconds),
    completed: row.completed === 1,
    updatedAt: row.updatedAt,
    videoUrl: row.videoUrl || null,
    anime: {
      slug: row.animeSlug,
      title: row.animeTitle,
      poster: { colors: [row.colorA, row.colorB], url: row.posterUrl || null },
    },
  };
}

/**
 * Progreso de reproducción por episodio y fila "Continuar viendo".
 * @param {import('better-sqlite3').Database} db
 */
export default function progressRouter(db) {
  const router = Router();
  const session = sessionMiddleware(db);

  router.use('/me/progress', sameOriginGuard());

  router.get('/me/progress', session, requireUser, (req, res) => {
    const rows = db.prepare(CONTINUE_SQL).all(req.user.id);
    const nextEpisodeStatement = db.prepare(
      `SELECT e2.id AS id, e2.number AS number, e2.title AS title,
              e2.video_url AS videoUrl, s2.number AS seasonNumber
         FROM episodes e2
         JOIN seasons s2 ON s2.id = e2.season_id
        WHERE s2.anime_id = ? AND e2.published = 1
          AND (s2.number > ? OR (s2.number = ? AND e2.number > ?))
        ORDER BY s2.number, e2.number
        LIMIT 1`
    );

    const seenAnime = new Set();
    const items = [];
    for (const row of rows) {
      if (seenAnime.has(row.animeSlug)) continue;
      seenAnime.add(row.animeSlug);
      const item = mapContinueRow(row);
      const next = nextEpisodeStatement.get(
        row.animeId,
        row.seasonNumber,
        row.seasonNumber,
        row.episodeNumber
      );
      item.nextEpisode = next
        ? {
            id: next.id,
            number: next.number,
            title: next.title,
            seasonNumber: next.seasonNumber,
            videoUrl: next.videoUrl || null,
          }
        : null;
      items.push(item);
      if (items.length >= 12) break;
    }
    res.json({ items });
  });

  router.get('/me/progress/anime/:slug', session, requireUser, (req, res) => {
    const anime = db.prepare('SELECT id FROM animes WHERE slug = ?').get(req.params.slug);
    if (!anime) {
      res.status(404).json({ error: 'not_found', message: 'Ese título no existe en el catálogo.' });
      return;
    }
    const rows = db
      .prepare(
        `SELECT w.episode_id AS episodeId,
                w.position_seconds AS positionSeconds,
                w.duration_seconds AS durationSeconds,
                w.completed
           FROM watch_progress w
           JOIN episodes e ON e.id = w.episode_id
           JOIN seasons s ON s.id = e.season_id
          WHERE w.user_id = ? AND s.anime_id = ?
          ORDER BY w.updated_at DESC`
      )
      .all(req.user.id, anime.id);

    res.json({
      items: rows.map((row) => ({
        episodeId: row.episodeId,
        positionSeconds: Number(row.positionSeconds) || 0,
        durationSeconds: row.durationSeconds === null ? null : Number(row.durationSeconds),
        completed: row.completed === 1,
      })),
    });
  });

  router.put('/me/progress/:episodeId', session, requireUser, (req, res) => {
    const episodeId = Number(req.params.episodeId);
    if (!Number.isInteger(episodeId) || episodeId <= 0) {
      res.status(400).json({ error: 'invalid_episode', message: 'Episodio no válido.' });
      return;
    }

    const episode = db
      .prepare(
        `SELECT e.id, e.duration_seconds AS duration
           FROM episodes e
           JOIN seasons s ON s.id = e.season_id
           JOIN animes a ON a.id = s.anime_id
          WHERE e.id = ? AND e.published = 1 AND a.status = 'published'`
      )
      .get(episodeId);

    if (!episode) {
      res.status(404).json({ error: 'not_found', message: 'Ese episodio no está disponible.' });
      return;
    }

    const duration = Number(req.body?.durationSeconds ?? episode.duration) || 0;
    let position = Number(req.body?.positionSeconds ?? 0);
    if (!Number.isFinite(position) || position < 0) position = 0;
    if (duration > 0 && position > duration) position = duration;
    const completed = duration > 0 && position / duration >= 0.9;

    db.prepare(
      `INSERT INTO watch_progress (user_id, episode_id, position_seconds, duration_seconds, completed, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id, episode_id) DO UPDATE SET
         position_seconds = excluded.position_seconds,
         duration_seconds = excluded.duration_seconds,
         completed = excluded.completed,
         updated_at = datetime('now')`
    ).run(req.user.id, episodeId, position, duration, completed ? 1 : 0);

    res.json({
      ok: true,
      episodeId,
      positionSeconds: position,
      durationSeconds: duration,
      completed,
    });
  });

  return router;
}
