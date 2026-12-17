import { app, housekeeping } from './app.js';
import { cfg } from './config.js';
import { db, remote } from './db.js';
import { startBackups } from './backup.js';

process.on('unhandledRejection', (e) => console.error('Promessa rejeitada sem tratamento:', e));
const clean = () => housekeeping().catch((e) => console.error('Limpeza falhou:', e.message));
clean();
setInterval(clean, 3600e3).unref();
startBackups();
const srv = app.listen(cfg.port, () => console.log(`Brota rodando em http://localhost:${cfg.port}`));
const stop = () => srv.close(() => { db.close(); process.exit(0); });
console.log(`Banco: ${remote ? 'Turso (nuvem)' : 'arquivo local'}`);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
