import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { animeSeed, genreSeed } from './seed-data.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_DATA_DIR = path.join(moduleDir, 'data');

/** Ruta del archivo de base de datos: DB_PATH > DATA_DIR/we-anime.db > server/data/we-anime.db */
export function resolveDbPath() {
  if (process.env.DB_PATH) return path.resolve(process.env.DB_PATH);
  const dir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : DEFAULT_DATA_DIR;
  return path.join(dir, 'we-anime.db');
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS genres (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS animes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  original_title TEXT,
  synopsis TEXT NOT NULL DEFAULT '',
  year INTEGER,
  type TEXT NOT NULL DEFAULT 'TV',
  age_rating TEXT,
  studio TEXT,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','hidden')),
  poster_color_a TEXT NOT NULL DEFAULT '#1f2a44',
  poster_color_b TEXT NOT NULL DEFAULT '#0b1020',
  poster_url TEXT,
  featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS anime_genres (
  anime_id INTEGER NOT NULL REFERENCES animes(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  PRIMARY KEY (anime_id, genre_id)
);

CREATE TABLE IF NOT EXISTS seasons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id INTEGER NOT NULL REFERENCES animes(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT,
  UNIQUE (anime_id, number)
);

CREATE TABLE IF NOT EXISTS episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  season_id INTEGER NOT NULL REFERENCES seasons(id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  title TEXT NOT NULL,
  synopsis TEXT,
  duration_seconds INTEGER,
  video_url TEXT,
  thumbnail_url TEXT,
  published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (season_id, number)
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','moderator','admin','founder')),
  bio TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  provider TEXT NOT NULL DEFAULT 'password' CHECK (provider IN ('password','google','linked')),
  google_sub TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0,1)),
  founder_pending INTEGER NOT NULL DEFAULT 0 CHECK (founder_pending IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  anime_id INTEGER NOT NULL REFERENCES animes(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, anime_id)
);

CREATE TABLE IF NOT EXISTS watch_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  position_seconds REAL NOT NULL DEFAULT 0,
  duration_seconds REAL,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed IN (0,1)),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, episode_id)
);

CREATE TABLE IF NOT EXISTS support_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  anime_slug TEXT,
  episode_number INTEGER,
  device TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_review','closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auth_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_anime_genres_genre ON anime_genres (genre_id);
CREATE INDEX IF NOT EXISTS idx_seasons_anime ON seasons (anime_id);
CREATE INDEX IF NOT EXISTS idx_episodes_season ON episodes (season_id);
CREATE INDEX IF NOT EXISTS idx_animes_status ON animes (status);
CREATE INDEX IF NOT EXISTS idx_animes_featured ON animes (featured);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_events_user ON auth_events (user_id);
`;

const USERS_UPGRADE_SQL = `
CREATE TABLE users_upgrade (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','moderator','admin','founder')),
  bio TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  provider TEXT NOT NULL DEFAULT 'password' CHECK (provider IN ('password','google','linked')),
  google_sub TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0 CHECK (email_verified IN (0,1)),
  founder_pending INTEGER NOT NULL DEFAULT 0 CHECK (founder_pending IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
)`;

/**
 * Migración aditiva de la tabla users: conserva los usuarios existentes y
 * amplía los roles permitidos (moderator, founder) y los campos de perfil.
 */
export function upgradeUsersTable(db) {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (!table?.sql) return false;

  const legacyRoles = !table.sql.includes("'founder'");
  if (legacyRoles) {
    // Reconstrucción con los mismos ids: las claves foráneas siguen siendo válidas.
    db.pragma('foreign_keys = OFF');
    try {
      db.exec('BEGIN');
      db.exec(USERS_UPGRADE_SQL);
      db.exec(`
        INSERT INTO users_upgrade (id, email, display_name, password_hash, role, bio, avatar_url,
                                   provider, google_sub, email_verified, founder_pending,
                                   created_at, updated_at)
        SELECT id, email, display_name, password_hash,
               CASE WHEN role = 'admin' THEN 'admin' ELSE 'user' END,
               '', NULL, 'password', NULL, 0, 0, created_at, created_at
          FROM users
      `);
      db.exec('DROP TABLE users');
      db.exec('ALTER TABLE users_upgrade RENAME TO users');
      db.exec('COMMIT');
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* la transacción ya estaba cerrada */
      }
      throw error;
    } finally {
      db.pragma('foreign_keys = ON');
    }
    return true;
  }

  // Bases creadas antes de añadir alguna columna de perfil.
  const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  const additions = [
    ['bio', "TEXT NOT NULL DEFAULT ''"],
    ['avatar_url', 'TEXT'],
    ['provider', "TEXT NOT NULL DEFAULT 'password'"],
    ['google_sub', 'TEXT'],
    ['email_verified', 'INTEGER NOT NULL DEFAULT 0'],
    ['founder_pending', 'INTEGER NOT NULL DEFAULT 0'],
    ['updated_at', 'TEXT'],
  ];
  for (const [name, type] of additions) {
    if (!columns.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
  }
  db.exec('UPDATE users SET updated_at = created_at WHERE updated_at IS NULL');
  return false;
}

export function migrate(db) {
  db.exec(SCHEMA);
  upgradeUsersTable(db);
  // El índice se crea después de la migración: en bases antiguas la columna aún no existía.
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users (google_sub) WHERE google_sub IS NOT NULL'
  );
}

/** Inserta el catálogo inicial solo si la base de datos está vacía. */
export function seed(db) {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM animes').get();
  if (existing.count > 0) return false;

  const insertGenre = db.prepare('INSERT INTO genres (slug, name) VALUES (?, ?)');
  const insertAnime = db.prepare(`
    INSERT INTO animes (slug, title, original_title, synopsis, year, type, age_rating, studio,
                        poster_color_a, poster_color_b, featured)
    VALUES (@slug, @title, @originalTitle, @synopsis, @year, @type, @ageRating, @studio,
            @colorA, @colorB, @featured)
  `);
  const insertAnimeGenre = db.prepare(
    'INSERT OR IGNORE INTO anime_genres (anime_id, genre_id) VALUES (?, ?)'
  );
  const insertSeason = db.prepare(
    'INSERT INTO seasons (anime_id, number, title) VALUES (?, ?, ?)'
  );
  const insertEpisode = db.prepare(`
    INSERT INTO episodes (season_id, number, title, duration_seconds)
    VALUES (?, ?, ?, ?)
  `);

  const run = db.transaction(() => {
    const genreIds = new Map();
    for (const genre of genreSeed) {
      const info = insertGenre.run(genre.slug, genre.name);
      genreIds.set(genre.slug, Number(info.lastInsertRowid));
    }

    for (const anime of animeSeed) {
      const info = insertAnime.run({
        slug: anime.slug,
        title: anime.title,
        originalTitle: anime.originalTitle,
        synopsis: anime.synopsis,
        year: anime.year,
        type: anime.type,
        ageRating: anime.ageRating,
        studio: anime.studio,
        colorA: anime.colors[0],
        colorB: anime.colors[1],
        featured: anime.featured ?? 0,
      });
      const animeId = Number(info.lastInsertRowid);

      for (const slug of anime.genres) {
        const genreId = genreIds.get(slug);
        if (genreId) insertAnimeGenre.run(animeId, genreId);
      }

      for (let seasonNumber = 1; seasonNumber <= anime.seasons; seasonNumber += 1) {
        const seasonInfo = insertSeason.run(
          animeId,
          seasonNumber,
          `Temporada ${seasonNumber}`
        );
        const seasonId = Number(seasonInfo.lastInsertRowid);
        for (let episodeNumber = 1; episodeNumber <= anime.episodesPerSeason; episodeNumber += 1) {
          insertEpisode.run(seasonId, episodeNumber, `Episodio ${episodeNumber}`, 1440);
        }
      }
    }
  });

  run();
  return true;
}

/**
 * Abre (o crea) la base de datos, aplica el esquema y siembra el catálogo.
 * @param {string} dbPath ruta del archivo o ':memory:'
 */
export function openDatabase(dbPath = resolveDbPath()) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  seed(db);
  return db;
}
