import fs from 'node:fs';
import path from 'node:path';
import { db, remote } from './db.js';
import { cfg } from './config.js';

const isBackup = (f) => /^brota-.*\.db$/.test(f);

// Backup local só existe no modo arquivo. No Turso, os backups e a restauração ficam com o próprio Turso.
export async function backupNow() {
  if (remote) return null;
  fs.mkdirSync(cfg.backupDir, { recursive: true, mode: 0o700 });
  const file = path.resolve(cfg.backupDir, `brota-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  await db.execute({ sql: 'VACUUM INTO ?', args: [file] }); // cópia consistente com o banco em uso
  fs.chmodSync(file, 0o600); // contém hashes de senha: só o dono lê (no Windows o chmod não tem efeito)
  const all = fs.readdirSync(cfg.backupDir).filter(isBackup).sort();
  for (const f of all.slice(0, Math.max(0, all.length - cfg.backupKeep))) fs.unlinkSync(path.join(cfg.backupDir, f));
  return file;
}

export function startBackups() {
  const ms = cfg.backupHours * 3600e3;
  if (remote || !(ms > 0)) return;
  const run = () => backupNow().catch((e) => console.error('Backup falhou:', e.message));
  let newest = 0;
  try { newest = Math.max(0, ...fs.readdirSync(cfg.backupDir).filter(isBackup).map((f) => fs.statSync(path.join(cfg.backupDir, f)).mtimeMs)); } catch { /* sem pasta ainda */ }
  if (Date.now() - newest > ms) run();
  setInterval(run, ms).unref();
}
