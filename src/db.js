import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import { cfg } from './config.js';

// Turso (nuvem) quando TURSO_DATABASE_URL existe; senão, arquivo SQLite local (desenvolvimento/testes/disco próprio).
export const remote = !!cfg.tursoUrl && !cfg.tursoUrl.startsWith('file:');
let url = cfg.tursoUrl;
if (!url) {
  const file = path.resolve(cfg.dbPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  url = 'file:' + file;
}
export const db = createClient({ url, authToken: remote ? cfg.tursoToken : undefined });

await db.executeMultiple(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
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
// Bancos criados por versões antigas não tinham a coluna "name".
const cols = (await db.execute('PRAGMA table_info(users)')).rows;
if (!cols.some((c) => c.name === 'name')) await db.execute("ALTER TABLE users ADD COLUMN name TEXT NOT NULL DEFAULT ''");
try { await db.execute('PRAGMA foreign_keys = ON'); } catch { /* a exclusão abaixo já apaga tudo explicitamente */ }

const run = (sql, args = []) => db.execute({ sql, args });
const one = async (sql, args = []) => (await run(sql, args)).rows[0];

// Somente consultas parametrizadas (nunca concatenar entrada do usuário no SQL).
export const q = {
  countUsers: async () => Number((await one('SELECT COUNT(*) AS n FROM users')).n),
  ping: () => one('SELECT 1 AS ok'),
  addUser: async (email, hash, name) => Number((await run('INSERT INTO users(email, pass_hash, name) VALUES(?, ?, ?)', [email, hash, name])).lastInsertRowid),
  userByEmail: (email) => one('SELECT id, email, name, pass_hash FROM users WHERE email = ?', [email]),
  delUser: (id) => db.batch([
    { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [id] },
    { sql: 'DELETE FROM reset_tokens WHERE user_id = ?', args: [id] },
    { sql: 'DELETE FROM user_data WHERE user_id = ?', args: [id] },
    { sql: 'DELETE FROM users WHERE id = ?', args: [id] },
  ], 'write'),
  setPass: (hash, id) => run('UPDATE users SET pass_hash = ? WHERE id = ?', [hash, id]),
  setName: (name, id) => run('UPDATE users SET name = ? WHERE id = ?', [name, id]),
  addSession: (jti, id, exp) => run('INSERT INTO sessions(jti, user_id, expires_at) VALUES(?, ?, ?)', [jti, id, exp]),
  sessionUser: (jti, now) => one('SELECT u.id, u.email, u.name, u.pass_hash FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.jti = ? AND s.expires_at > ?', [jti, now]),
  delSession: (jti) => run('DELETE FROM sessions WHERE jti = ?', [jti]),
  delUserSessions: (id) => run('DELETE FROM sessions WHERE user_id = ?', [id]),
  delOtherSessions: (id, jti) => run('DELETE FROM sessions WHERE user_id = ? AND jti <> ?', [id, jti]),
  addReset: (hash, id, exp, created) => run('INSERT INTO reset_tokens(token_hash, user_id, expires_at, created_at) VALUES(?, ?, ?, ?)', [hash, id, exp, created]),
  resetByHash: (hash, now) => one('SELECT user_id FROM reset_tokens WHERE token_hash = ? AND expires_at > ?', [hash, now]),
  lastReset: async (id) => Number((await one('SELECT MAX(created_at) AS c FROM reset_tokens WHERE user_id = ?', [id])).c || 0),
  delUserResets: (id) => run('DELETE FROM reset_tokens WHERE user_id = ?', [id]),
  purge: (now) => db.batch([
    { sql: 'DELETE FROM sessions WHERE expires_at <= ?', args: [now] },
    { sql: 'DELETE FROM reset_tokens WHERE expires_at <= ?', args: [now] },
  ], 'write'),
  getData: (id) => one('SELECT data, version FROM user_data WHERE user_id = ?', [id]),
  insData: (id, data) => run('INSERT INTO user_data(user_id, data, version) VALUES(?, ?, 1)', [id, data]),
  updData: async (data, id, version) => (await run("UPDATE user_data SET data = ?, version = version + 1, updated_at = datetime('now') WHERE user_id = ? AND version = ?", [data, id, version])).rowsAffected,
};
