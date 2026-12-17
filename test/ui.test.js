import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replace(/<script[^>]*src=[^>]*><\/script>/, '');
const js = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function boot({ logged = true, saved = null, config = { registration: true, reset: true }, url = 'http://localhost/', put = 200 } = {}) {
  const dom = new JSDOM(html, { runScripts: 'outside-only', url });
  const w = dom.window, calls = [], errors = [];
  w.scrollTo = () => {};
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  w.addEventListener('error', (e) => errors.push(e.message));
  w.fetch = async (url, o = {}) => {
    calls.push({ url, method: o.method, body: o.body });
    const res = (s, j) => ({ ok: s < 400, status: s, json: async () => j });
    if (url === '/api/config') return res(200, config);
    if (url === '/api/me') return logged ? res(200, { email: 'vini@exemplo.com', name: 'Vini Costa' }) : res(401, { error: 'x' });
    if (url === '/api/data' && o.method === 'GET') return res(200, { data: saved, version: saved ? 3 : 0 });
    if (url === '/api/data' && o.method === 'PUT') return put === 200 ? res(200, { version: 9 }) : res(put, { error: 'conflito' });
    if (['/api/auth/forgot', '/api/auth/reset', '/api/auth/password'].includes(url)) return res(200, { ok: true });
    if (url === '/api/auth/login') return res(200, { email: 'vini@exemplo.com', name: 'Vini Costa' });
    if (url === '/api/auth/register') return res(201, { email: 'novo@exemplo.com', name: JSON.parse(o.body).name });
    if (url === '/api/profile') return res(200, { name: JSON.parse(o.body).name });
    return res(404, { error: 'x' });
  };
  w.eval(js);
  return { w, calls, errors, d: w.document };
}
const type = (w, el, v) => { el.value = v; el.dispatchEvent(new w.Event('input', { bubbles: true })); };
const go = async (w, h) => { w.location.hash = h; await wait(30); };

test('sem sessão mostra o login; com sessão mostra o app', async () => {
  let t = boot({ logged: false }); await wait(50);
  assert.equal(t.d.querySelector('#auth').hidden, false);
  assert.equal(t.d.querySelector('#app').hidden, true);
  t = boot(); await wait(50);
  assert.equal(t.d.querySelector('#app').hidden, false);
  assert.equal(t.d.querySelector('#who').textContent, 'Vini');
  assert.match(t.d.querySelector('#v h1').textContent, /Olá, Vini/);
});

test('login pelo formulário entra no app', async () => {
  const { w, d, errors } = boot({ logged: false }); await wait(50);
  type(w, d.querySelector('#em'), 'vini@exemplo.com'); type(w, d.querySelector('#pw'), 'senha-bem-longa-123');
  d.querySelector('#af').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await wait(80);
  assert.equal(d.querySelector('#app').hidden, false);
  assert.deepEqual(errors, []);
});

test('todas as telas renderizam sem erro e os cálculos funcionam', async () => {
  const { w, d, errors, calls } = boot(); await wait(50);
  for (const h of ['painel', 'metas', 'reserva', 'cartao', 'renda', 'habitos', 'faxina', 'calendario', 'extras']) {
    await go(w, h);
    assert.ok(d.querySelector('#v').innerHTML.length > 200, h);
  }
  await go(w, 'painel');
  type(w, d.querySelector('[data-k=ganho]'), '5000'); type(w, d.querySelector('[data-k=gasto]'), '3000'); type(w, d.querySelector('[data-k=invisto]'), '1500');
  assert.match(d.querySelector('#lv').textContent, /30%/);
  type(w, d.querySelector('[data-k=gasto]'), '6000');
  assert.match(d.querySelector('#lv').textContent, /gasta mais do que ganha/);
  await go(w, 'metas'); d.querySelector('[data-add=metas]').click();
  type(w, d.querySelector('[data-k="L.metas.0.n"]'), '<img src=x onerror=alert(1)>');
  type(w, d.querySelector('[data-k="L.metas.0.c"]'), '12000');
  const f = new Date(); f.setFullYear(f.getFullYear() + 1); type(w, d.querySelector('[data-k="L.metas.0.p"]'), f.toISOString().slice(0, 10));
  assert.match(d.querySelector('#mt0').textContent, /Meta/);
  assert.equal(d.querySelectorAll('#v img').length, 0, 'texto do usuário não pode virar HTML');
  await go(w, 'reserva'); type(w, d.querySelector('[data-k="R.c"]'), '2000');
  assert.match(d.querySelector('#lv').textContent, /12\.000,00/);
  await go(w, 'habitos'); d.querySelector('[data-k="H.sel.0"]').click(); await wait(10);
  d.querySelector('.dy').click(); assert.equal(d.querySelector('[id^=hc]').textContent, '1');
  await wait(900);
  const puts = calls.filter((c) => c.method === 'PUT');
  assert.ok(puts.length >= 1);
  const body = JSON.parse(puts.at(-1).body);
  assert.equal(body.version, 3 - 3 + (puts.length > 1 ? 9 : 0));
  assert.deepEqual(Object.keys(body.data).sort(), ['A', 'C', 'H', 'L', 'R', 'rv', 'devo', 'gasto', 'ganho', 'invisto', 'meta', 'meta2', 'qm'].filter((k) => k in body.data).sort());
  assert.deepEqual(errors, []);
});

test('dados salvos incompletos/corrompidos não quebram a tela', async () => {
  const { w, d, errors } = boot({ saved: { L: { metas: [null, 5, { n: 'ok', c: '10' }] }, A: [1, 2], H: 'x', R: null } }); await wait(50);
  for (const h of ['painel', 'metas', 'renda', 'habitos', 'reserva']) await go(w, h);
  assert.deepEqual(errors, []);
});

test('limpar planner volta ao estado inicial de verdade (sem estado compartilhado)', async () => {
  const { w, d, errors } = boot(); await wait(50);
  type(w, d.querySelector('[data-k=ganho]'), '777');
  d.querySelector('#rs').click(); d.querySelector('#rs').click(); await wait(20);
  assert.equal(d.querySelector('[data-k=ganho]').value, '');
  assert.deepEqual(errors, []);
});

test('acessibilidade: todo campo de todas as telas tem nome acessível', async () => {
  const { w, d } = boot(); await wait(50);
  await go(w, 'metas'); d.querySelector('[data-add=metas]').click();
  await go(w, 'habitos'); d.querySelector('[data-k="H.sel.0"]').click(); await wait(10);
  for (const h of ['painel', 'metas', 'reserva', 'cartao', 'renda', 'habitos', 'faxina', 'calendario', 'extras']) {
    await go(w, h);
    const sem = [...d.querySelectorAll('#v input, #v select')].filter((i) => i.type !== 'checkbox' && !i.getAttribute('aria-label'));
    assert.deepEqual(sem.map((i) => i.dataset.k), [], `campos sem nome em ${h}`);
  }
});

test('calendário e roda da vida', async () => {
  const { w, d, errors } = boot(); await wait(50);
  await go(w, 'calendario');
  assert.match(d.querySelector('#v').textContent, /Carnaval/);
  assert.match(d.querySelector('#v').textContent, /Black Friday/);
  await go(w, 'extras');
  const antes = d.querySelector('.rd .pa').getAttribute('points');
  type(w, d.querySelector('[data-k="rv.a.0"]'), '8');
  assert.notEqual(d.querySelector('.rd .pa').getAttribute('points'), antes);
  assert.deepEqual(errors, []);
});

test('recuperar senha: link do e-mail abre o formulário de nova senha', async () => {
  const { w, d, calls, errors } = boot({ logged: false, url: 'http://localhost/#reset=' + 'a'.repeat(30) }); await wait(50);
  assert.equal(d.querySelector('#auth').hidden, false);
  assert.equal(d.querySelector('#emw').hidden, true);
  assert.equal(d.querySelector('#pww').hidden, false);
  type(w, d.querySelector('#pw'), 'nova-senha-bem-forte');
  d.querySelector('#af').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await wait(60);
  const c = calls.find((x) => x.url === '/api/auth/reset');
  assert.equal(JSON.parse(c.body).token, 'a'.repeat(30));
  assert.match(d.querySelector('#ai').textContent, /Senha alterada/);
  assert.deepEqual(errors, []);
});

test('esqueci minha senha: pede o link e mostra resposta neutra', async () => {
  const { w, d, calls } = boot({ logged: false }); await wait(50);
  assert.equal(d.querySelector('#fg').hidden, false);
  d.querySelector('#fg').click();
  assert.equal(d.querySelector('#pww').hidden, true);
  type(w, d.querySelector('#em'), 'vini@exemplo.com');
  d.querySelector('#af').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await wait(60);
  assert.ok(calls.some((x) => x.url === '/api/auth/forgot'));
  assert.match(d.querySelector('#ai').textContent, /Se esse e-mail tiver conta/);
});

test('cadastros fechados escondem "Criar conta"; recuperação desligada esconde o link', async () => {
  const { d } = boot({ logged: false, config: { registration: false, reset: false } }); await wait(50);
  assert.equal(d.querySelector('#t-up').hidden, true);
  assert.equal(d.querySelector('#fg').hidden, true);
});

test('criar conta exige marcar a política de privacidade (enviado ao servidor)', async () => {
  const { w, d, calls } = boot({ logged: false }); await wait(50);
  d.querySelector('#t-up').click();
  assert.equal(d.querySelector('#accw').hidden, false);
  type(w, d.querySelector('#em'), 'novo@exemplo.com'); type(w, d.querySelector('#pw'), 'senha-bem-longa-123');
  d.querySelector('#acc').checked = true;
  d.querySelector('#af').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await wait(60);
  const c = calls.find((x) => x.url === '/api/auth/register');
  assert.equal(JSON.parse(c.body).accept, true);
});

test('conflito de versão mostra o botão Recarregar', async () => {
  const { w, d } = boot({ put: 409 }); await wait(50);
  type(w, d.querySelector('[data-k=ganho]'), '10'); await wait(900);
  assert.equal(d.querySelector('#rl').hidden, false);
  assert.match(d.querySelector('#sv').textContent, /mudaram/);
});

test('alterar senha pelo diálogo chama a API', async () => {
  const { w, d, calls } = boot(); await wait(50);
  d.querySelector('#chg').click();
  type(w, d.querySelector('#pc'), 'senha-bem-longa-123'); type(w, d.querySelector('#pn'), 'outra-senha-forte-456');
  d.querySelector('#pf').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await wait(60);
  assert.deepEqual(JSON.parse(calls.find((x) => x.url === '/api/auth/password').body), { current: 'senha-bem-longa-123', next: 'outra-senha-forte-456' });
  assert.match(d.querySelector('#po').textContent, /Senha alterada/);
});

test('cadastro mostra o campo de nome e envia o nome', async () => {
  const { w, d, calls } = boot({ logged: false }); await wait(50);
  assert.equal(d.querySelector('#nmw').hidden, true);
  d.querySelector('#t-up').click();
  assert.equal(d.querySelector('#nmw').hidden, false);
  type(w, d.querySelector('#nm'), 'Vini Costa'); type(w, d.querySelector('#em'), 'novo@exemplo.com'); type(w, d.querySelector('#pw'), 'senha-bem-longa-123');
  d.querySelector('#acc').checked = true;
  d.querySelector('#af').dispatchEvent(new w.Event('submit', { cancelable: true, bubbles: true })); await wait(80);
  assert.equal(JSON.parse(calls.find((x) => x.url === '/api/auth/register').body).name, 'Vini Costa');
  assert.match(d.querySelector('#v h1').textContent, /Olá, Vini/);
});

test('salvar nome pela conta atualiza a saudação', async () => {
  const { w, d } = boot(); await wait(50);
  d.querySelector('#chg').click();
  assert.equal(d.querySelector('#pnm').value, 'Vini Costa');
  type(w, d.querySelector('#pnm'), 'Maria Clara'); d.querySelector('#pns').click(); await wait(60);
  assert.equal(d.querySelector('#who').textContent, 'Maria');
  assert.match(d.querySelector('#v h1').textContent, /Olá, Maria/);
});
