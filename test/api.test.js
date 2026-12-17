import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { createClient } from '@libsql/client';

const tmp = path.join(os.tmpdir(), `brota-test-${process.pid}`);
Object.assign(process.env, {
  JWT_SECRET: 'x'.repeat(48), DB_PATH: `${tmp}.db`, BACKUP_DIR: `${tmp}-bk`, AUTH_RATE_MAX: '8',
  MAIL_TRANSPORT: 'json', APP_URL: 'https://brota.exemplo.com', CONTACT_EMAIL: 'contato@exemplo.com',
});
const { app } = await import('../src/app.js');
const mail = await import('../src/mail.js');
const { backupNow } = await import('../src/backup.js');
const srv = app.listen(0);
const base = `http://127.0.0.1:${srv.address().port}`;
test.after(() => srv.close());

const call = async (method, url, body, cookie, extra = {}) => {
  const r = await fetch(base + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(extra.nocsrf ? {} : { 'X-Brota': '1' }), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const sc = r.headers.get('set-cookie');
  return { r, s: r.status, j: await r.json().catch(() => ({})), cookie: sc ? sc.split(';')[0] : null, raw: sc };
};
const PW = 'senha-bem-longa-123';
const reg = (email, password = PW) => call('POST', '/api/auth/register', { email, password, accept: true });
let ca, cb;

test('cabeçalhos de segurança, robots, saúde e política de privacidade', async () => {
  const r = await fetch(base + '/');
  assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.doesNotMatch(csp, /googleapis|gstatic|https?:\/\//, 'nenhum host externo permitido');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.match(r.headers.get('x-robots-tag'), /noindex/);
  assert.match(r.headers.get('permissions-policy'), /camera=\(\)/);
  assert.equal((await fetch(base + '/.env')).status, 404);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  assert.deepEqual(await (await fetch(base + '/healthz')).json(), { ok: true });
  const pv = await (await fetch(base + '/privacidade')).text();
  assert.match(pv, /contato@exemplo\.com/);
  assert.doesNotMatch(pv, /\{\{/);
  assert.equal((await fetch(base + '/fonts/plus-jakarta-sans-latin-400-normal.woff2')).status, 200);
});

test('CSP estática: a página só usa recursos próprios e nenhum script/handler inline', async () => {
  const html = await (await fetch(base + '/')).text();
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'sem <script> inline');
  assert.doesNotMatch(html, /\son\w+\s*=/i, 'sem onclick= e similares');
  for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) if (!m[1].startsWith('/privacidade')) assert.doesNotMatch(m[1], /^(https?:)?\/\//, m[1]);
  const css = await (await fetch(base + '/app.css')).text();
  assert.doesNotMatch(css, /url\(\s*['"]?https?:/i);
  assert.doesNotMatch(css, /@import/);
});

test('config pública', async () => {
  assert.deepEqual((await call('GET', '/api/config')).j, { registration: true, reset: true });
});

test('cadastro: validações, aceite da política e cookie seguro', async () => {
  assert.equal((await reg('nao-e-email')).s, 400);
  assert.equal((await reg('a@b.com', 'curta')).s, 400);
  assert.equal((await reg('a@b.com', 'x'.repeat(80))).s, 400);
  assert.equal((await call('POST', '/api/auth/register', { email: 'a@b.com', password: PW })).s, 400, 'sem aceite');
  const a = await call('POST', '/api/auth/register', { email: 'Ana@Exemplo.com', password: PW, accept: true, name: '  Ana\n Souza  ' });
  assert.equal(a.s, 201);
  assert.equal(a.j.email, 'ana@exemplo.com');
  assert.equal(a.j.name, 'Ana Souza');
  assert.match(a.raw, /HttpOnly/i);
  assert.match(a.raw, /SameSite=Strict/i);
  ca = a.cookie;
  cb = (await reg('bia@exemplo.com')).cookie;
  assert.equal((await reg('ANA@exemplo.com')).s, 409);
});

test('login: mensagens iguais para usuário inexistente e senha errada', async () => {
  const x = await call('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: 'errada-errada-1' });
  const y = await call('POST', '/api/auth/login', { email: 'ninguem@exemplo.com', password: 'errada-errada-1' });
  assert.equal(x.s, 401); assert.equal(y.s, 401);
  assert.equal(x.j.error, y.j.error);
  assert.equal((await call('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: PW })).s, 200);
});

test('injeção de SQL e NoSQL no login não autentica', async () => {
  assert.equal((await call('POST', '/api/auth/login', { email: "' OR 1=1 --", password: PW })).s, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: { $ne: '' }, password: { $ne: '' } })).s, 401);
});

test('CSRF: POST sem o cabeçalho X-Brota é bloqueado', async () => {
  assert.equal((await call('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: PW }, null, { nocsrf: true })).s, 403);
});

test('sessão: sem cookie, adulterado, "alg none" e token forjado são rejeitados', async () => {
  assert.equal((await call('GET', '/api/me')).s, 401);
  assert.equal((await call('GET', '/api/me', undefined, ca + 'x')).s, 401);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  assert.equal((await call('GET', '/api/me', undefined, 'brota_session=' + `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: '1', jti: 'x' })}.`)).s, 401);
  assert.equal((await call('GET', '/api/me', undefined, 'brota_session=' + jwt.sign({ jti: 'x' }, 'outro-segredo-qualquer-com-mais-de-32-chars', { subject: '1' }))).s, 401);
  const assinadoSemSessao = jwt.sign({ jti: 'nao-existe' }, process.env.JWT_SECRET, { subject: '1', algorithm: 'HS256' });
  assert.equal((await call('GET', '/api/me', undefined, 'brota_session=' + assinadoSemSessao)).s, 401, 'token válido mas sem sessão no banco');
  assert.equal((await call('GET', '/api/me', undefined, ca)).j.email, 'ana@exemplo.com');
});

test('dados: versão, validação, limite e isolamento entre usuários', async () => {
  assert.equal((await call('GET', '/api/data')).s, 401);
  assert.deepEqual((await call('GET', '/api/data', undefined, ca)).j, { data: null, version: 0 });
  assert.equal((await call('PUT', '/api/data', { data: { ganho: '5000' }, version: 1 }, ca)).s, 409);
  const p = await call('PUT', '/api/data', { data: { ganho: '5000', L: { metas: [] }, rv: { a: {}, b: {} } }, version: 0 }, ca);
  assert.equal(p.s, 200); assert.equal(p.j.version, 1);
  assert.equal((await call('PUT', '/api/data', { data: { ganho: '1' }, version: 0 }, ca)).s, 409);
  assert.equal((await call('PUT', '/api/data', { data: { hack: 1 }, version: 1 }, ca)).s, 400);
  assert.equal((await call('PUT', '/api/data', { data: [1], version: 1 }, ca)).s, 400);
  assert.equal((await call('PUT', '/api/data', { data: { ganho: 'x'.repeat(520000) }, version: 1 }, ca)).s, 413);
  assert.equal((await call('PUT', '/api/data', { data: { ganho: 'x'.repeat(700000) }, version: 1 }, ca)).s, 413);
  assert.equal((await call('PUT', '/api/data', '{json quebrado', ca)).s, 400);
  assert.equal((await call('GET', '/api/data', undefined, ca)).j.data.ganho, '5000');
  assert.deepEqual((await call('GET', '/api/data', undefined, cb)).j, { data: null, version: 0 });
});

test('nome: aparece em /me, pode ser alterado e é limitado a 60 caracteres', async () => {
  assert.equal((await call('GET', '/api/me', undefined, ca)).j.name, 'Ana Souza');
  assert.equal((await call('PUT', '/api/profile', { name: 'Ana Maria' }, ca)).j.name, 'Ana Maria');
  assert.equal((await call('PUT', '/api/profile', { name: 'x'.repeat(100) }, ca)).j.name.length, 60);
  assert.equal((await call('PUT', '/api/profile', { name: 'Ana Souza' }, ca)).s, 200);
  assert.equal((await call('PUT', '/api/profile', { name: 'x' })).s, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: PW })).j.name, 'Ana Souza');
});

test('logout revoga de verdade: o cookie copiado deixa de funcionar', async () => {
  const c = (await call('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: PW })).cookie;
  assert.equal((await call('GET', '/api/me', undefined, c)).s, 200);
  const r = await call('POST', '/api/auth/logout', {}, c);
  assert.equal(r.s, 200);
  assert.match(r.raw, /brota_session=;/);
  assert.equal((await call('GET', '/api/me', undefined, c)).s, 401, 'token copiado não vale mais');
  assert.equal((await call('GET', '/api/me', undefined, ca)).s, 200, 'outra sessão segue ativa');
});

test('trocar senha: exige a atual e derruba os outros dispositivos', async () => {
  const email = 'carla@exemplo.com', NEW = 'outra-senha-forte-456';
  const c1 = (await reg(email)).cookie;
  const c2 = (await call('POST', '/api/auth/login', { email, password: PW })).cookie;
  assert.equal((await call('POST', '/api/auth/password', { current: 'errada-errada-1', next: NEW }, c1)).s, 401);
  assert.equal((await call('POST', '/api/auth/password', { current: PW, next: 'curta' }, c1)).s, 400);
  assert.equal((await call('POST', '/api/auth/password', { current: PW, next: PW }, c1)).s, 400);
  assert.equal((await call('POST', '/api/auth/password', { current: PW, next: NEW }, c1)).s, 200);
  assert.equal((await call('GET', '/api/me', undefined, c1)).s, 200, 'sessão atual continua');
  assert.equal((await call('GET', '/api/me', undefined, c2)).s, 401, 'outro dispositivo foi desconectado');
  assert.equal((await call('POST', '/api/auth/login', { email, password: PW })).s, 401);
  assert.equal((await call('POST', '/api/auth/login', { email, password: NEW })).s, 200);
});

test('recuperar senha: resposta idêntica, link de uso único, revoga sessões', async () => {
  const email = 'dani@exemplo.com', NEW = 'senha-recuperada-789';
  const old = (await reg(email)).cookie;
  const unknown = await call('POST', '/api/auth/forgot', { email: 'fantasma@exemplo.com' });
  mail.lastMail && (mail.lastMail.to = null);
  const known = await call('POST', '/api/auth/forgot', { email });
  assert.equal(unknown.s, 200); assert.deepEqual(unknown.j, known.j);
  for (let i = 0; i < 20 && !(await import('../src/mail.js')).lastMail?.text; i++) await new Promise((r) => setTimeout(r, 50));
  const m = (await import('../src/mail.js')).lastMail;
  assert.match(m.to[0].address ?? m.to, /dani@exemplo\.com/);
  const token = m.text.match(/#reset=([\w-]+)/)[1];
  assert.ok(m.text.includes('https://brota.exemplo.com/#reset='), 'link usa APP_URL, não o Host da requisição');
  assert.equal((await call('POST', '/api/auth/reset', { token: 'token-invalido-123456789012', password: NEW })).s, 400);
  assert.equal((await call('POST', '/api/auth/reset', { token, password: 'curta' })).s, 400);
  assert.equal((await call('POST', '/api/auth/reset', { token, password: NEW })).s, 200);
  assert.equal((await call('POST', '/api/auth/reset', { token, password: NEW + 'x' })).s, 400, 'uso único');
  assert.equal((await call('GET', '/api/me', undefined, old)).s, 401, 'sessões antigas revogadas');
  assert.equal((await call('POST', '/api/auth/login', { email, password: NEW })).s, 200);
  const again = await call('POST', '/api/auth/forgot', { email });
  assert.equal(again.s, 200);
});

test('backup: gera cópia consistente, com permissão restrita e retenção', async () => {
  const f = await backupNow();
  // Windows não aplica permissões Unix (chmod); a checagem vale em Linux/macOS, onde o servidor roda.
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  const b = createClient({ url: 'file:' + f });
  assert.ok(Number((await b.execute('SELECT COUNT(*) AS n FROM users')).rows[0].n) >= 2);
  b.close();
});

test('excluir conta: exige senha, apaga dados e sessões', async () => {
  assert.equal((await call('DELETE', '/api/account', { password: 'errada-errada-1' }, cb)).s, 401);
  assert.equal((await call('DELETE', '/api/account', { password: PW }, cb)).s, 200);
  assert.equal((await call('GET', '/api/me', undefined, cb)).s, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: 'bia@exemplo.com', password: PW })).s, 401);
  const chk = createClient({ url: 'file:' + process.env.DB_PATH });
  for (const t of ['user_data', 'sessions', 'reset_tokens']) {
    const n = (await chk.execute(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id NOT IN (SELECT id FROM users)`)).rows[0].n;
    assert.equal(Number(n), 0, `${t}: sobrou lixo de conta excluída`);
  }
  chk.close();
});

test('rate limit: bloqueia força bruta no login (deve ser o último)', async () => {
  let last = 0;
  for (let i = 0; i < 15 && last !== 429; i++) last = (await call('POST', '/api/auth/login', { email: 'ana@exemplo.com', password: 'errada-errada-1' })).s;
  assert.equal(last, 429);
});

test('config do Turso: URL remota sem token impede o servidor de iniciar', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['src/server.js'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 15000,
    env: { PATH: process.env.PATH, JWT_SECRET: 'x'.repeat(48), TURSO_DATABASE_URL: 'libsql://exemplo.turso.io' },
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /TURSO_AUTH_TOKEN/);
});
