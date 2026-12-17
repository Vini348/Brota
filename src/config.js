// Toda configuração vem do ambiente (.env em dev; variáveis do host em produção).
try { process.loadEnvFile(); } catch { /* sem .env: usa o ambiente do host */ }

const e = process.env;
const prod = e.NODE_ENV === 'production';
const tp = e.TRUST_PROXY ?? '';

export const cfg = {
  prod,
  port: Number(e.PORT) || 3000,
  jwtSecret: e.JWT_SECRET || '',
  dbPath: e.DB_PATH || './data/brota.db',
  tursoUrl: e.TURSO_DATABASE_URL || '', // se definido, usa o Turso (nuvem) em vez de arquivo local
  tursoToken: e.TURSO_AUTH_TOKEN || '',
  trustProxy: tp === '' ? false : /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? 1 : tp,
  cookieSecure: e.COOKIE_SECURE ? e.COOKIE_SECURE === 'true' : prod,
  allowRegistration: e.ALLOW_REGISTRATION !== 'false',
  authMax: Number(e.AUTH_RATE_MAX) || 10,
  appUrl: (e.APP_URL || '').replace(/\/$/, ''),
  smtp: e.SMTP_HOST ? { host: e.SMTP_HOST, port: Number(e.SMTP_PORT) || 587, secure: e.SMTP_SECURE === 'true', auth: e.SMTP_USER ? { user: e.SMTP_USER, pass: e.SMTP_PASS || '' } : undefined } : null,
  mailJson: e.MAIL_TRANSPORT === 'json',
  mailFrom: e.MAIL_FROM || 'Brota <no-reply@localhost>',
  contactEmail: e.CONTACT_EMAIL || '',
  maxUsers: Number(e.MAX_USERS) || 0,
  backupDir: e.BACKUP_DIR || './data/backups',
  backupKeep: Number(e.BACKUP_KEEP) || 7,
  backupHours: e.BACKUP_INTERVAL_HOURS === undefined || e.BACKUP_INTERVAL_HOURS === '' ? 24 : Number(e.BACKUP_INTERVAL_HOURS),
  indexing: e.ALLOW_INDEXING === 'true',
};

if (cfg.jwtSecret.length < 32) {
  console.error('JWT_SECRET ausente ou curto (mínimo 32 caracteres). Rode "npm run gen-secret" e coloque no .env.');
  process.exit(1);
}
if (cfg.tursoUrl && !cfg.tursoUrl.startsWith('file:') && !cfg.tursoToken) {
  console.error('TURSO_AUTH_TOKEN é obrigatório quando TURSO_DATABASE_URL aponta para o Turso.');
  process.exit(1);
}
if (cfg.smtp && !cfg.appUrl) {
  console.error('APP_URL é obrigatório quando SMTP_HOST está definido (usado nos links de recuperação de senha).');
  process.exit(1);
}
if (prod && !cfg.contactEmail) console.warn('Aviso: defina CONTACT_EMAIL (aparece na política de privacidade).');
