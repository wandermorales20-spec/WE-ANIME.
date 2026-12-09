import express from 'express';

const DEFAULT_LIMIT = 24;
const MAX_LIMIT = 60;
const MAX_QUERY_LENGTH = 80;

const SORTS = {
  title: 'a.title COLLATE NOCASE ASC',
  year_desc: 'a.year DESC, a.title COLLATE NOCASE ASC',
  year_asc: 'a.year ASC, a.title COLLATE NOCASE ASC',
};

const BASE_COLUMNS = `
  a.id, a.slug, a.title, a.original_title, a.synopsis, a.year, a.type, a.age_rating, a.studio,
  a.poster_color_a, a.poster_color_b, a.poster_url, a.featured, a.status,
  (SELECT COUNT(*) FROM seasons s WHERE s.anime_id = a.id) AS season_count,
  (SELECT COUNT(*) FROM episodes e
     JOIN seasons s2 ON s2.id = e.season_id
    WHERE s2.anime_id = a.id AND e.published = 1) AS episode_count
`;

function toInt(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

export default function catalogRouter(db) {
  const router = express.Router();
  const statements = new Map();

  function prepare(sql) {
    let statement = statements.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  }

  function genresByAnimeId(ids) {
    const grouped = new Map();
    if (ids.length === 0) return grouped;
    const placeholders = ids.map(() => '?').join(',');
    const rows = prepare(
      `SELECT ag.anime_id AS animeId, g.slug, g.name
         FROM anime_genres ag
         JOIN genres g ON g.id = ag.genre_id
        WHERE ag.anime_id IN (${placeholders})
        ORDER BY g.name COLLATE NOCASE`
    ).all(...ids);
    for (const row of rows) {
      if (!grouped.has(row.animeId)) grouped.set(row.animeId, []);
      grouped.get(row.animeId).push({ slug: row.slug, name: row.name });
    }
    return grouped;
  }

  function serializeAnime(row, genres) {
    return {
      id: row.id,
      slug: row.slug,
      status: row.status,
      title: row.title,
      originalTitle: row.original_title,
      synopsis: row.synopsis,
      year: row.year,
      type: row.type,
      ageRating: row.age_rating,
      studio: row.studio,
      featured: Boolean(row.featured),
      poster: {
        colors: [row.poster_color_a, row.poster_color_b],
        url: row.poster_url || null,
      },
      genres: genres.map((genre) => genre.name),
      genreSlugs: genres.map((genre) => genre.slug),
      seasonCount: row.season_count,
      episodeCount: row.episode_count,
    };
  }

  router.get('/health', (req, res) => {
    const counts = prepare(`
      SELECT (SELECT COUNT(*) FROM animes WHERE status = 'published') AS animes,
             (SELECT COUNT(*) FROM seasons) AS seasons,
             (SELECT COUNT(*) FROM episodes) AS episodes,
             (SELECT COUNT(*) FROM genres) AS genres
    `).get();
    res.json({
      status: 'ok',
      service: 'we-anime-api',
      uptimeSeconds: Math.round(process.uptime()),
      catalog: counts,
    });
  });

  router.get('/genres', (req, res) => {
    const rows = prepare(`
      SELECT g.slug, g.name, COUNT(a.id) AS total
        FROM genres g
        LEFT JOIN anime_genres ag ON ag.genre_id = g.id
        LEFT JOIN animes a ON a.id = ag.anime_id AND a.status = 'published'
       GROUP BY g.id
       ORDER BY g.name COLLATE NOCASE
    `).all();
    res.json({ items: rows });
  });

  router.get('/animes', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, MAX_QUERY_LENGTH) : '';
    const genre = typeof req.query.genre === 'string' ? req.query.genre.trim().toLowerCase() : '';
    const limit = toInt(req.query.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = toInt(req.query.offset, 0, 0, 100000);
    const sort = SORTS[req.query.sort] ? req.query.sort : 'title';
    const onlyFeatured = req.query.featured === '1' || req.query.featured === 'true';

    const where = ["a.status = 'published'"];
    const params = { limit, offset };

    if (q) {
      where.push('(a.title LIKE @q OR IFNULL(a.original_title, \'\') LIKE @q)');
      params.q = `%${q.replace(/[%_]/g, (match) => `\\${match}`)}%`;
    }
    if (genre && genre !== 'todos') {
      where.push(`EXISTS (
        SELECT 1 FROM anime_genres ag
          JOIN genres g ON g.id = ag.genre_id
         WHERE ag.anime_id = a.id AND g.slug = @genre
      )`);
      params.genre = genre;
    }
    if (onlyFeatured) where.push('a.featured = 1');

    const whereSql = where.join(' AND ');
    const rows = prepare(
      `SELECT ${BASE_COLUMNS} FROM animes a WHERE ${whereSql} ORDER BY ${SORTS[sort]} LIMIT @limit OFFSET @offset`
    ).all(params);
    const total = prepare(`SELECT COUNT(*) AS total FROM animes a WHERE ${whereSql}`).get(params).total;
    const genreMap = genresByAnimeId(rows.map((row) => row.id));

    res.json({
      items: rows.map((row) => serializeAnime(row, genreMap.get(row.id) ?? [])),
      total,
      limit,
      offset,
      hasMore: offset + rows.length < total,
    });
  });

  router.get('/animes/:slug', (req, res) => {
    const row = prepare(`SELECT ${BASE_COLUMNS} FROM animes a WHERE a.slug = ? AND a.status = 'published'`).get(
      req.params.slug
    );
    if (!row) {
      return res.status(404).json({ error: 'not_found', message: 'Ese anime no existe o no está publicado.' });
    }

    const genreMap = genresByAnimeId([row.id]);
    const seasonRows = prepare(
      'SELECT id, number, title FROM seasons WHERE anime_id = ? ORDER BY number'
    ).all(row.id);
    const episodeStatement = prepare(`
      SELECT id, number, title, synopsis, duration_seconds, video_url, thumbnail_url
        FROM episodes
       WHERE season_id = ? AND published = 1
       ORDER BY number
    `);

    const seasons = seasonRows.map((season) => ({
      number: season.number,
      title: season.title,
      episodes: episodeStatement.all(season.id).map((episode) => ({
        id: episode.id,
        number: episode.number,
        title: episode.title,
        synopsis: episode.synopsis,
        durationSeconds: episode.duration_seconds,
        videoUrl: episode.video_url,
        thumbnailUrl: episode.thumbnail_url,
      })),
    }));

    // Representación del recurso: los campos del anime también en la raíz,
    // conservando `anime` y `seasons` para los clientes existentes.
    const anime = serializeAnime(row, genreMap.get(row.id) ?? []);
    res.json({ ...anime, anime, seasons });
  });

  return router;
}
