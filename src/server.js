import { app, housekeeping } from './app.js';
import { cfg } from './config.js';
import { db } from './db.js';
import { startBackups } from './backup.js';

process.on('unhandledRejection', (e) => console.error('Promessa rejeitada sem tratamento:', e));
housekeeping();
setInterval(housekeeping, 3600e3).unref();
startBackups();
const srv = app.listen(cfg.port, () => console.log(`Brota rodando em http://localhost:${cfg.port}`));
const stop = () => srv.close(() => { db.close(); process.exit(0); });
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
