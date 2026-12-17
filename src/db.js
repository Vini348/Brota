import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

fs.mkdirSync(path.dirname(path.resolve(cfg.dbPath)), { recursive: true });
export const db = new Database(cfg.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_data(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions(
  jti TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS reset_tokens(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);`);

if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'name')) db.exec("ALTER TABLE users ADD COLUMN name TEXT NOT NULL DEFAULT ''");

// Somente consultas parametrizadas (sem concatenar entrada do usuário no SQL).
export const q = {
  addUser: db.prepare('INSERT INTO users(email, pass_hash, name) VALUES(?, ?, ?)'),
  userByEmail: db.prepare('SELECT id, email, name, pass_hash FROM users WHERE email = ?'),
  userById: db.prepare('SELECT id, email, name, pass_hash FROM users WHERE id = ?'),
  delUser: db.prepare('DELETE FROM users WHERE id = ?'),
  getData: db.prepare('SELECT data, version FROM user_data WHERE user_id = ?'),
  insData: db.prepare('INSERT INTO user_data(user_id, data, version) VALUES(?, ?, 1)'),
  countUsers: db.prepare('SELECT COUNT(*) AS n FROM users'),
  ping: db.prepare('SELECT 1 AS ok'),
  setName: db.prepare('UPDATE users SET name = ? WHERE id = ?'),
  setPass: db.prepare('UPDATE users SET pass_hash = ? WHERE id = ?'),
  addSession: db.prepare('INSERT INTO sessions(jti, user_id, expires_at) VALUES(?, ?, ?)'),
  sessionUser: db.prepare('SELECT u.id, u.email, u.name, u.pass_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.jti = ? AND s.expires_at > ?'),
  delSession: db.prepare('DELETE FROM sessions WHERE jti = ?'),
  delUserSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  delOtherSessions: db.prepare('DELETE FROM sessions WHERE user_id = ? AND jti <> ?'),
  addReset: db.prepare('INSERT INTO reset_tokens(token_hash, user_id, expires_at, created_at) VALUES(?, ?, ?, ?)'),
  resetByHash: db.prepare('SELECT user_id FROM reset_tokens WHERE token_hash = ? AND expires_at > ?'),
  lastReset: db.prepare('SELECT MAX(created_at) AS c FROM reset_tokens WHERE user_id = ?'),
  delUserResets: db.prepare('DELETE FROM reset_tokens WHERE user_id = ?'),
  purge: db.transaction((now) => {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    db.prepare('DELETE FROM reset_tokens WHERE expires_at <= ?').run(now);
  }),
  updData: db.prepare("UPDATE user_data SET data = ?, version = version + 1, updated_at = datetime('now') WHERE user_id = ? AND version = ?"),
};
