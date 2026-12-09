import assert from 'node:assert/strict';
import test from 'node:test';
import Database from 'better-sqlite3';
import { migrate } from '../server/db.js';

const LEGACY_USERS = `
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

test('la migración conserva los usuarios de una base anterior', () => {
  const db = new Database(':memory:');
  try {
    db.exec(LEGACY_USERS);
    db.prepare(
      "INSERT INTO users (id, email, display_name, password_hash, role) VALUES (7, 'viejo@we-anime.test', 'Cuenta Vieja', 'hash-falso', 'admin')"
    ).run();

    migrate(db);

    const user = db.prepare('SELECT * FROM users WHERE id = 7').get();
    assert.ok(user, 'el usuario anterior debe seguir existiendo con su id');
    assert.equal(user.email, 'viejo@we-anime.test');
    assert.equal(user.display_name, 'Cuenta Vieja');
    assert.equal(user.password_hash, 'hash-falso');
    assert.equal(user.role, 'admin', 'el rol de administración se conserva');
    assert.equal(user.bio, '');
    assert.equal(user.avatar_url, null);
    assert.equal(user.provider, 'password');
    assert.equal(user.email_verified, 0);
    assert.equal(user.founder_pending, 0);
  } finally {
    db.close();
  }
});

test('la base migrada admite los roles nuevos y los índices de Google', () => {
  const db = new Database(':memory:');
  try {
    db.exec(LEGACY_USERS);
    db.prepare(
      "INSERT INTO users (email, display_name, password_hash) VALUES ('fan@we-anime.test', 'Fan', 'hash')"
    ).run();
    migrate(db);

    // El CHECK antiguo solo permitía user|admin: ahora debe aceptar founder.
    db.prepare("UPDATE users SET role = 'founder' WHERE email = 'fan@we-anime.test'").run();
    assert.equal(db.prepare("SELECT role FROM users WHERE email = 'fan@we-anime.test'").get().role, 'founder');

    // El índice único parcial sobre google_sub existe y evita duplicados.
    db.prepare("UPDATE users SET google_sub = 'google-123' WHERE email = 'fan@we-anime.test'").run();
    db.prepare(
      "INSERT INTO users (email, display_name, password_hash) VALUES ('otro@we-anime.test', 'Otro', 'hash')"
    ).run();
    assert.throws(
      () => db.prepare("UPDATE users SET google_sub = 'google-123' WHERE email = 'otro@we-anime.test'").run(),
      /UNIQUE/i
    );
  } finally {
    db.close();
  }
});

test('la migración es idempotente', () => {
  const db = new Database(':memory:');
  try {
    db.exec(LEGACY_USERS);
    db.prepare(
      "INSERT INTO users (email, display_name, password_hash) VALUES ('dos@we-anime.test', 'Dos', 'hash')"
    ).run();
    migrate(db);
    migrate(db);
    migrate(db);
    const count = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
    assert.equal(count, 1);
  } finally {
    db.close();
  }
});
