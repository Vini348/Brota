import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cfg } from './config.js';
import { q } from './db.js';
import { sendMail, resetEnabled } from './mail.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const COOKIE = 'brota_session';
const DAY = 864e5;
const KEYS = new Set(['L', 'A', 'C', 'H', 'R', 'qm', 'rv', 'ganho', 'gasto', 'invisto', 'devo', 'meta', 'meta2']);
const DUMMY = bcrypt.hashSync('hash-falso-para-igualar-o-tempo', 12);
const cookieOpts = { httpOnly: true, secure: cfg.cookieSecure, sameSite: 'strict', path: '/' };

const bad = (res, code, error) => res.status(code).json({ error });
const okEmail = (e) => typeof e === 'string' && e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const okPass = (p) => typeof p === 'string' && p.length >= 10 && Buffer.byteLength(p) <= 72;
const okData = (d) => d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d).every((k) => KEYS.has(k));
const sha = (s) => createHash('sha256').update(s).digest('hex');
const cleanName = (n) => (typeof n === 'string' ? n.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '');
const normEmail = (e) => (typeof e === 'string' ? e.trim().toLowerCase() : '');
const registrationOpen = async () => cfg.allowRegistration && (!cfg.maxUsers || (await q.countUsers()) < cfg.maxUsers);

// Sessão = JWT assinado + registro no banco (jti). Logout, troca de senha e exclusão revogam de verdade.
const issue = async (res, id) => {
  const jti = randomUUID();
  await q.addSession(jti, id, Date.now() + 7 * DAY);
  const t = jwt.sign({ jti }, cfg.jwtSecret, { algorithm: 'HS256', subject: String(id), expiresIn: '7d' });
  res.cookie(COOKIE, t, { ...cookieOpts, maxAge: 7 * DAY });
  return jti;
};
const readToken = (req) => jwt.verify(req.cookies?.[COOKIE] || '', cfg.jwtSecret, { algorithms: ['HS256'] });
const requireAuth = async (req, res, next) => {
  try {
    const p = readToken(req);
    const u = await q.sessionUser(String(p.jti), Date.now());
    if (!u || u.id !== Number(p.sub)) throw new Error('sessão inválida');
    req.user = u;
    req.jti = p.jti;
    next();
  } catch {
    bad(res, 401, 'Sessão expirada. Entre novamente.');
  }
};
// CSRF: cookie SameSite=Strict + cabeçalho customizado obrigatório em métodos que alteram dados.
const csrf = (req, res, next) =>
  ['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.get('x-brota') === '1' ? next() : bad(res, 403, 'Requisição inválida.');

const lim = (o) => rateLimit({ windowMs: 15 * 60e3, standardHeaders: true, legacyHeaders: false, ...o });
const loginLimit = lim({ limit: cfg.authMax, skipSuccessfulRequests: true, message: { error: 'Muitas tentativas. Tente novamente em alguns minutos.' } });
const sensLimit = lim({ limit: cfg.authMax, skipSuccessfulRequests: true, message: { error: 'Muitas tentativas. Tente novamente em alguns minutos.' } });
const regLimit = lim({ limit: cfg.authMax * 3, message: { error: 'Muitos cadastros deste endereço. Tente mais tarde.' } });
const forgotLimit = lim({ windowMs: 60 * 60e3, limit: Math.max(5, Math.ceil(cfg.authMax / 2)), message: { error: 'Muitos pedidos de recuperação. Tente mais tarde.' } });
const apiLimit = lim({ limit: 600, message: { error: 'Muitas requisições.' } });

export const housekeeping = () => q.purge(Date.now());

const policy = fs.readFileSync(path.join(here, 'privacidade.html'), 'utf8')
  .replace('{{CONTACT}}', (cfg.contactEmail || 'o contato informado pelo operador do site').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])));

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', cfg.trustProxy);
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
}));
app.use((_req, res, next) => {
  res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (!cfg.indexing) res.set('X-Robots-Tag', 'noindex, nofollow');
  next();
});
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, apiLimit);
app.use(express.json({ limit: '600kb' }));
app.use(cookieParser());
app.use('/api', csrf);

app.get('/healthz', async (_req, res) => { try { await q.ping(); res.json({ ok: true }); } catch { bad(res, 503, 'banco indisponível'); } });
app.get('/privacidade', (_req, res) => res.type('html').send(policy));
app.get('/api/config', async (_req, res) => res.json({ registration: await registrationOpen(), reset: resetEnabled }));

app.post('/api/auth/register', regLimit, async (req, res) => {
  if (!(await registrationOpen())) return bad(res, 403, 'Os cadastros estão fechados no momento.');
  const { email, password, accept } = req.body || {};
  const name = cleanName(req.body?.name);
  const em = normEmail(email);
  if (!okEmail(em)) return bad(res, 400, 'E-mail inválido.');
  if (!okPass(password)) return bad(res, 400, 'A senha deve ter de 10 a 72 caracteres.');
  if (accept !== true) return bad(res, 400, 'Aceite a política de privacidade para criar a conta.');
  const hash = await bcrypt.hash(password, 12);
  try {
    const id = await q.addUser(em, hash, name);
    await issue(res, id);
    res.status(201).json({ email: em, name });
  } catch (e) {
    if (/constraint/i.test(`${e.code} ${e.message}`)) return bad(res, 409, 'Não foi possível criar a conta. Se você já tem cadastro, entre.');
    throw e;
  }
});

app.post('/api/auth/login', loginLimit, async (req, res) => {
  const { email, password } = req.body || {};
  const em = normEmail(email);
  const u = okEmail(em) ? await q.userByEmail(em) : undefined;
  const pw = typeof password === 'string' ? password.slice(0, 200) : '';
  const ok = await bcrypt.compare(pw, u?.pass_hash || DUMMY); // mesmo custo com ou sem usuário
  if (!u || !ok) return bad(res, 401, 'E-mail ou senha incorretos.');
  await issue(res, u.id);
  res.json({ email: u.email, name: u.name });
});

app.post('/api/auth/logout', async (req, res) => {
  try { await q.delSession(String(readToken(req).jti)); } catch { /* já sem sessão */ }
  res.clearCookie(COOKIE, cookieOpts);
  res.json({ ok: true });
});
app.get('/api/me', requireAuth, (req, res) => res.json({ email: req.user.email, name: req.user.name }));
app.put('/api/profile', requireAuth, async (req, res) => {
  const name = cleanName(req.body?.name);
  await q.setName(name, req.user.id);
  res.json({ name });
});

app.post('/api/auth/password', requireAuth, sensLimit, async (req, res) => {
  const { current, next } = req.body || {};
  if (!(await bcrypt.compare(typeof current === 'string' ? current.slice(0, 200) : '', req.user.pass_hash))) return bad(res, 401, 'Senha atual incorreta.');
  if (!okPass(next)) return bad(res, 400, 'A nova senha deve ter de 10 a 72 caracteres.');
  if (next === current) return bad(res, 400, 'A nova senha deve ser diferente da atual.');
  await q.setPass(await bcrypt.hash(next, 12), req.user.id);
  await q.delOtherSessions(req.user.id, req.jti); // derruba os outros dispositivos
  res.json({ ok: true });
});

// Resposta idêntica exista o e-mail ou não (não revela quem tem conta).
app.post('/api/auth/forgot', forgotLimit, async (req, res) => {
  const em = normEmail(req.body?.email);
  res.json({ ok: true });
  try {
    if (!resetEnabled || !okEmail(em)) return;
    const u = await q.userByEmail(em);
    if (!u || Date.now() - (await q.lastReset(u.id)) < 2 * 60e3) return;
    const raw = randomBytes(32).toString('base64url');
    await q.addReset(sha(raw), u.id, Date.now() + 30 * 60e3, Date.now());
    const link = `${cfg.appUrl || `http://localhost:${cfg.port}`}/#reset=${raw}`;
    sendMail(u.email, 'Brota: recuperação de senha',
      `Recebemos um pedido para redefinir a senha da sua conta no Brota.\n\nUse este link (vale por 30 minutos e funciona uma única vez):\n${link}\n\nSe não foi você, ignore este e-mail: nada será alterado.`)
      .catch((e) => console.error('Falha ao enviar e-mail:', e.message));
  } catch (e) { console.error('Falha na recuperação de senha:', e.message); }
});

app.post('/api/auth/reset', sensLimit, async (req, res) => {
  const { token, password } = req.body || {};
  if (!okPass(password)) return bad(res, 400, 'A senha deve ter de 10 a 72 caracteres.');
  const row = typeof token === 'string' && token.length < 200 ? await q.resetByHash(sha(token), Date.now()) : undefined;
  if (!row) return bad(res, 400, 'Link inválido ou expirado. Peça um novo.');
  await q.setPass(await bcrypt.hash(password, 12), row.user_id);
  await q.delUserResets(row.user_id);
  await q.delUserSessions(row.user_id);
  res.json({ ok: true });
});

app.get('/api/data', requireAuth, async (req, res) => {
  const r = await q.getData(req.user.id);
  res.json(r ? { data: JSON.parse(r.data), version: r.version } : { data: null, version: 0 });
});

app.put('/api/data', requireAuth, async (req, res) => {
  const { data, version } = req.body || {};
  if (!okData(data) || !Number.isInteger(version) || version < 0) return bad(res, 400, 'Dados inválidos.');
  const s = JSON.stringify(data);
  if (s.length > 512e3) return bad(res, 413, 'Dados grandes demais.');
  const cur = await q.getData(req.user.id);
  if (!cur) {
    if (version !== 0) return bad(res, 409, 'Versão desatualizada.');
    await q.insData(req.user.id, s);
    return res.json({ version: 1 });
  }
  if ((await q.updData(s, req.user.id, version)) !== 1) return bad(res, 409, 'Versão desatualizada.');
  res.json({ version: version + 1 });
});

app.delete('/api/account', requireAuth, sensLimit, async (req, res) => {
  const pw = typeof req.body?.password === 'string' ? req.body.password.slice(0, 200) : '';
  if (!(await bcrypt.compare(pw, req.user.pass_hash))) return bad(res, 401, 'Senha incorreta.');
  await q.delUser(req.user.id); // dados, sessões e tokens somem junto (ON DELETE CASCADE)
  res.clearCookie(COOKIE, cookieOpts);
  res.json({ ok: true });
});

app.use('/api', (_req, res) => bad(res, 404, 'Rota não encontrada.'));
app.use(express.static(path.join(here, '../public'), { maxAge: cfg.prod ? '1h' : 0 }));
app.use((err, _req, res, _next) => {
  const s = err.status || err.statusCode;
  if (s && s < 500) return bad(res, s, s === 413 ? 'Dados grandes demais.' : 'Requisição inválida.');
  console.error(err);
  bad(res, 500, 'Erro interno.');
});
