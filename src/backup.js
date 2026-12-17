import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { cfg } from './config.js';

const isBackup = (f) => /^brota-.*\.db$/.test(f);

export async function backupNow() {
  fs.mkdirSync(cfg.backupDir, { recursive: true, mode: 0o700 });
  const file = path.join(cfg.backupDir, `brota-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  await db.backup(file); // cópia consistente com o banco em uso
  fs.chmodSync(file, 0o600); // contém hashes de senha: só o dono lê (no Windows o chmod não tem efeito)
  const all = fs.readdirSync(cfg.backupDir).filter(isBackup).sort();
  for (const f of all.slice(0, Math.max(0, all.length - cfg.backupKeep))) fs.unlinkSync(path.join(cfg.backupDir, f));
  return file;
}

export function startBackups() {
  const ms = cfg.backupHours * 3600e3;
  if (!(ms > 0)) return;
  const run = () => backupNow().catch((e) => console.error('Backup falhou:', e.message));
  let newest = 0;
  try { newest = Math.max(0, ...fs.readdirSync(cfg.backupDir).filter(isBackup).map((f) => fs.statSync(path.join(cfg.backupDir, f)).mtimeMs)); } catch { /* sem pasta ainda */ }
  if (Date.now() - newest > ms) run();
  setInterval(run, ms).unref();
}
