'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

// Where data lives. On a host, set DATA_DIR to a persistent disk/volume so the
// database and uploaded photos survive redeploys.
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');
const UPLOAD_DIR = process.env.DATA_DIR ? path.join(DATA_DIR, 'uploads') : path.join(__dirname, 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'shotspot.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const BCRYPT_COST = 12;
const TAGS = ['sunset', 'sunrise', 'urban', 'nature', 'cars', 'architecture', 'night', 'water', 'portrait', 'wildlife'];

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE
                  CHECK (length(username) BETWEEN 3 AND 25),
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    bio           TEXT NOT NULL DEFAULT '' CHECK (length(bio) <= 200),
    is_banned     INTEGER NOT NULL DEFAULT 0 CHECK (is_banned IN (0, 1)),
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS spots (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title          TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
    description    TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
    lat            REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
    lng            REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
    photo_filename TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
  CREATE INDEX IF NOT EXISTS idx_spots_user ON spots(user_id);

  CREATE TABLE IF NOT EXISTS tags (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS spot_tags (
    spot_id INTEGER NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (spot_id, tag_id)
  );

  CREATE TABLE IF NOT EXISTS favorites (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    spot_id    INTEGER NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    PRIMARY KEY (user_id, spot_id)
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    spot_id    INTEGER NOT NULL REFERENCES spots(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    rating     INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment    TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 500),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    UNIQUE (spot_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_reviews_spot ON reviews(spot_id);

  CREATE TABLE IF NOT EXISTS sessions (
    sid     TEXT PRIMARY KEY,
    sess    TEXT NOT NULL,
    expires INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
`);

// ---------------------------------------------------------------------------
// Seed: fixed tag list + first admin from environment variables
// ---------------------------------------------------------------------------
const insertTag = db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
db.transaction(() => TAGS.forEach((t) => insertTag.run(t)))();

function seedAdmin() {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) {
    console.warn('Note: ADMIN_USERNAME / ADMIN_PASSWORD not set, so no admin account was seeded.');
    return;
  }
  if (!/^[a-zA-Z0-9_]{3,25}$/.test(username) || password.length < 8 || password.length > 64) {
    console.warn('Note: ADMIN_USERNAME or ADMIN_PASSWORD is invalid (username 3-25 [a-zA-Z0-9_], password 8-64 chars). Admin not seeded.');
    return;
  }
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) return;
  const hash = bcrypt.hashSync(password, BCRYPT_COST);
  db.prepare("INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'admin')").run(username, hash);
  console.log(`Seeded admin account "${username}".`);
}
seedAdmin();

// ---------------------------------------------------------------------------
// Session store backed by SQLite (MemoryStore is not meant for production)
// ---------------------------------------------------------------------------
function createSessionStore(session) {
  const Store = session.Store;
  const getStmt = db.prepare('SELECT sess FROM sessions WHERE sid = ? AND expires > ?');
  const setStmt = db.prepare('INSERT OR REPLACE INTO sessions (sid, sess, expires) VALUES (?, ?, ?)');
  const delStmt = db.prepare('DELETE FROM sessions WHERE sid = ?');
  const touchStmt = db.prepare('UPDATE sessions SET expires = ? WHERE sid = ?');
  const pruneStmt = db.prepare('DELETE FROM sessions WHERE expires <= ?');
  const ONE_DAY = 24 * 60 * 60 * 1000;

  const expiryOf = (sess) =>
    sess && sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + ONE_DAY;

  class SqliteStore extends Store {
    constructor() {
      super();
      const timer = setInterval(() => pruneStmt.run(Date.now()), 15 * 60 * 1000);
      timer.unref();
    }
    get(sid, cb) {
      try {
        const row = getStmt.get(sid, Date.now());
        cb(null, row ? JSON.parse(row.sess) : null);
      } catch (err) {
        cb(err);
      }
    }
    set(sid, sess, cb) {
      try {
        setStmt.run(sid, JSON.stringify(sess), expiryOf(sess));
        cb && cb(null);
      } catch (err) {
        cb && cb(err);
      }
    }
    destroy(sid, cb) {
      try {
        delStmt.run(sid);
        cb && cb(null);
      } catch (err) {
        cb && cb(err);
      }
    }
    touch(sid, sess, cb) {
      try {
        touchStmt.run(expiryOf(sess), sid);
        cb && cb(null);
      } catch (err) {
        cb && cb(err);
      }
    }
  }
  return new SqliteStore();
}

module.exports = { db, UPLOAD_DIR, TAGS, BCRYPT_COST, createSessionStore };
