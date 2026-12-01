/* Segurança: usuários (admin/viewer), sessões no SQLite, configurações de acesso, travas contra
   auto-bloqueio, força bruta, modo demonstração e senha do broker MQTT. Tudo por HTTP, como o navegador. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import mqtt from 'mqtt';
import { openDb } from '../server/db.js';
import { Hub } from '../server/hub.js';
import { createAuth } from '../server/auth.js';
import { createZones } from '../server/zones.js';
import { createApp } from '../server/app.js';
import { startMqtt } from '../server/sources/mqtt.js';

const results = [];
const test = async (name, fn) => { await fn(); results.push(name); console.log(`ok ${results.length} - ${name}`); };
const quiet = { log() {}, warn() {} };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echomap-auth-'));
const config = {
  defaultDeviceId: 'node1', offlineAfterMs: 10000, thresholds: { nearMissCm: 50, impactG: 3 },
  mqtt: { embeddedBroker: false, port: 0 }, serial: { deviceId: 'node1' }, anchor: { radiusM: 100, hours: 4 },
  discovery: { enabled: false }, safeZones: [],
};
const hubDb = openDb(path.join(dir, 'hub.db'));
const hub = new Hub({ db: hubDb, config });
const usb = { state: { status: 'idle' }, publicState: () => ({ status: 'idle' }) };
const servers = [];
const ADMIN = { user: 'familia', password: 'Senha-Forte-123' };
const anon = (addr) => ({ socket: { remoteAddress: addr }, headers: {} });

/* um servidor com banco próprio; "from" escolhe o endereço de origem (127.0.0.2 = outro aparelho) */
async function serve(authOpts = {}, dbFile = path.join(dir, `${Math.random().toString(16).slice(2)}.db`)) {
  const db = openDb(dbFile);
  const auth = createAuth({ db, dataDir: dir, password: ADMIN.password, user: ADMIN.user, log: quiet, ...authOpts });
  const zones = createZones({ db, dataDir: path.join(dir, 'z'), initial: [], onChange: () => {} });
  hub.zones = zones;
  const app = createApp({ config, db, hub, usb, auth, zones });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const req = (method, p, { body, from = '127.0.0.2', cookie, ua } = {}) => new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port: server.address().port, method, path: p, localAddress: from,
      headers: { ...(data ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(ua ? { 'User-Agent': ua } : {}) } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
  /* entra e devolve só "echomap_sess=..." */
  const login = async (user, password, from = '127.0.0.2', ua) => {
    const r = await req('POST', '/api/login', { from, ua, body: { user, password } });
    assert.equal(r.status, 200, `login ${user}: ${r.text}`);
    return r.headers['set-cookie'][0].split(';')[0];
  };
  return { server, req, login, auth, db };
}

await test('banco vazio: o primeiro admin nasce do DASHBOARD_USER/DASHBOARD_PASS e não é recriado depois', async () => {
  const file = path.join(dir, 'seed.db');
  const s = await serve({}, file);
  const users = s.db.raw.prepare('SELECT username, role, is_active, must_change_password, password_hash FROM users').all();
  assert.equal(users.length, 1);
  assert.deepEqual([users[0].username, users[0].role, users[0].is_active, users[0].must_change_password], ['familia', 'admin', 1, 0]);
  assert.match(users[0].password_hash, /^scrypt\$/);
  assert.ok(!users[0].password_hash.includes(ADMIN.password));
  await s.login('FAMILIA', ADMIN.password); /* usuário sem diferença de maiúsculas */
  /* reiniciar com outra senha no .env não sobrescreve quem já existe (o banco manda) */
  const again = createAuth({ db: openDb(file), dataDir: dir, password: 'outra-senha-999', user: 'familia', log: quiet });
  assert.equal(again.userCount(), 1);
  assert.equal(again.login(anon('10.0.0.9'), 'outra-senha-999', 'familia').status, 401);
  /* ...a não ser com DASHBOARD_RESET_ADMIN=1 (recuperação sem perder o acesso) */
  const reset = createAuth({ db: openDb(file), dataDir: dir, password: 'outra-senha-999', user: 'familia', resetAdmin: true, log: quiet });
  assert.equal(reset.login(anon('10.0.0.9'), 'outra-senha-999', 'familia').ok, true);
});

await test('sem login: API e comandos recusados (401), páginas levam ao login', async () => {
  const { req } = await serve();
  assert.equal((await req('GET', '/api/state')).status, 401);
  assert.equal((await req('POST', '/api/devices/node1/command', { body: { cmd: 'wifi', ssid: 'x', pass: '12345678' } })).status, 401);
  assert.equal((await req('POST', '/api/zones', { body: { name: 'X', lat: 1, lon: 1, radiusM: 50 } })).status, 401);
  assert.equal((await req('GET', '/api/users')).status, 401);
  const page = await req('GET', '/');
  assert.equal(page.status, 302);
  assert.match(page.headers.location, /^\/login\.html/);
  assert.equal((await req('GET', '/login.html')).status, 200);
  assert.equal((await req('GET', '/api/health')).status, 200);
});

await test('cabeçalhos de segurança: nosniff, sem iframe e Referrer-Policy em páginas, API e redirecionamentos', async () => {
  const { req } = await serve();
  for (const p of ['/', '/login.html', '/api/health', '/api/state']) {
    const r = await req('GET', p);
    assert.equal(r.headers['x-content-type-options'], 'nosniff', p);
    assert.equal(r.headers['x-frame-options'], 'DENY', p);
    assert.equal(r.headers['content-security-policy'], "frame-ancestors 'none'", p);
    assert.equal(r.headers['referrer-policy'], 'same-origin', p);
    assert.equal(r.headers['x-powered-by'], undefined, p);
  }
});

await test('login: senha certa abre a API com cookie HttpOnly; errada e usuário inexistente dão 401; logout encerra', async () => {
  const { req } = await serve();
  assert.equal((await req('POST', '/api/login', { body: { user: 'familia', password: 'errada' } })).status, 401);
  assert.equal((await req('POST', '/api/login', { body: { user: 'ninguem', password: ADMIN.password } })).status, 401);
  const ok = await req('POST', '/api/login', { from: '127.0.0.3', body: ADMIN });
  assert.equal(ok.status, 200);
  assert.match(ok.headers['set-cookie'][0], /HttpOnly; SameSite=Lax/);
  assert.match(ok.headers['set-cookie'][0], /Max-Age=86400/, 'sessão padrão de 24 h');
  assert.doesNotMatch(ok.text, /password_hash|scrypt|salt/i);
  const c = ok.headers['set-cookie'][0].split(';')[0];
  const st = await req('GET', '/api/state', { from: '127.0.0.3', cookie: c });
  assert.equal(st.status, 200);
  assert.equal(st.json.config.auth.password, undefined, 'a senha nunca vai para outro aparelho');
  assert.equal((await req('GET', '/api/state', { cookie: 'echomap_sess=forjado-forjado-forjado-forjado' })).status, 401);
  const out = await req('POST', '/api/logout', { from: '127.0.0.3', cookie: c });
  assert.match(out.headers['set-cookie'][0], /Max-Age=0/);
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.3', cookie: c })).status, 401, 'o mesmo cookie não vale mais');
});

await test('força bruta: 5 erros bloqueiam por 5 min com 429 e Retry-After; o limite vem das configurações', async () => {
  const { req, login } = await serve();
  for (let i = 0; i < 5; i += 1) assert.equal((await req('POST', '/api/login', { from: '127.0.0.4', body: { user: 'familia', password: 'x' } })).status, 401);
  const blocked = await req('POST', '/api/login', { from: '127.0.0.4', body: ADMIN });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 240);
  assert.match(blocked.json.error, /5 min/);
  /* admin (pelo próprio computador) muda a política: 3 tentativas, 1 minuto */
  const st = await req('PATCH', '/api/auth/settings', { from: '127.0.0.1', body: { max_login_attempts: 3, lockout_minutes: 1 } });
  assert.equal(st.status, 200);
  for (let i = 0; i < 3; i += 1) await req('POST', '/api/login', { from: '127.0.0.5', body: { user: 'outro', password: 'x' } });
  const b2 = await req('POST', '/api/login', { from: '127.0.0.5', body: { user: 'outro', password: 'x' } });
  assert.equal(b2.status, 429);
  assert.ok(Number(b2.headers['retry-after']) <= 60);
  assert.equal((await req('PATCH', '/api/auth/settings', { from: '127.0.0.1', body: { session_ttl_hours: 5 } })).status, 400);
  assert.equal((await req('PATCH', '/api/auth/settings', { from: '127.0.0.1', body: { max_login_attempts: 1 } })).status, 400);
  void login;
});

await test('admin gerencia usuários: cria, valida, edita, redefine senha e exclui (sem hash nas respostas)', async () => {
  const { req, login } = await serve();
  const c = await login(ADMIN.user, ADMIN.password);
  const mk = (body) => req('POST', '/api/users', { cookie: c, body });
  const created = await mk({ username: 'Avaliador.1', display_name: 'Prof. Ana', email: 'ana@exemplo.com', password: 'senha-da-ana', role: 'viewer', must_change_password: false });
  assert.equal(created.status, 201);
  assert.equal(created.json.username, 'avaliador.1', 'usuário em minúsculas');
  assert.equal((await mk({ username: 'avaliador.1', password: 'outra-senha-1' })).status, 409);
  assert.equal((await mk({ username: 'ab', password: 'senha-boa-1' })).status, 400);
  assert.equal((await mk({ username: 'com espaco', password: 'senha-boa-1' })).status, 400);
  assert.equal((await mk({ username: 'curta', password: '1234567' })).status, 400);
  assert.equal((await mk({ username: 'mail', password: 'senha-boa-1', email: 'nao-e-email' })).status, 400);
  assert.equal((await mk({ username: 'papel', password: 'senha-boa-1', role: 'root' })).status, 400);
  const id = created.json.id;
  const ed = await req('PATCH', `/api/users/${id}`, { cookie: c, body: { display_name: 'Profa. Ana Lima', role: 'admin' } });
  assert.equal(ed.status, 200);
  assert.deepEqual([ed.json.display_name, ed.json.role], ['Profa. Ana Lima', 'admin']);
  const list = await req('GET', '/api/users', { cookie: c });
  assert.equal(list.json.users.length, 2);
  assert.doesNotMatch(list.text, /password_hash|scrypt|salt/i);
  const rs = await req('POST', `/api/users/${id}/reset-password`, { cookie: c, body: { password: 'nova-senha-da-ana' } });
  assert.equal(rs.status, 200);
  assert.equal(rs.json.must_change_password, true, 'senha redefinida pede troca no próximo acesso');
  assert.equal((await req('DELETE', `/api/users/${id}`, { cookie: c })).status, 200);
  assert.equal((await req('GET', '/api/users', { cookie: c })).json.users.length, 1);
  assert.equal((await req('DELETE', '/api/users/9999', { cookie: c })).status, 404);
});

await test('viewer: vê as telas, mexe só na própria conta e recebe 403 em administração e comandos', async () => {
  const { req, login } = await serve();
  const ca = await login(ADMIN.user, ADMIN.password);
  await req('POST', '/api/users', { cookie: ca, body: { username: 'vovo', display_name: 'Vovó', password: 'senha-da-vovo', role: 'viewer', must_change_password: false } });
  const cv = await login('vovo', 'senha-da-vovo', '127.0.0.6');
  const as = (m, p, body) => req(m, p, { from: '127.0.0.6', cookie: cv, body });
  for (const p of ['/api/state', '/api/events', '/api/zones', '/api/heatmap', '/api/auth/me', '/api/auth/sessions']) assert.equal((await as('GET', p)).status, 200, p);
  assert.equal((await as('GET', '/api/state')).json.config.portalPassword, undefined, 'senha do portal da placa só para admin');
  for (const [m, p, body] of [
    ['POST', '/api/devices/node1/command', { cmd: 'locate' }], ['POST', '/api/devices/node1/command', { cmd: 'wifi', ssid: 'x', pass: '12345678' }],
    ['POST', '/api/devices/node1/command', { cmd: 'calibrate_start' }], ['POST', '/api/zones', { name: 'X', lat: 1, lon: 1, radiusM: 50 }],
    ['DELETE', '/api/zones/1'], ['POST', '/api/email/test', {}], ['POST', '/api/events/1/ack'], ['PATCH', '/api/devices/node1', { name: 'x' }],
    ['GET', '/api/users'], ['POST', '/api/users', { username: 'hacker', password: 'senha-123-x' }], ['GET', '/api/auth/settings'],
    ['PATCH', '/api/auth/settings', { allow_public_readonly: true }], ['POST', '/api/serial/release', { minutes: 3 }], ['GET', '/api/host-wifi'],
  ]) assert.equal((await as(m, p, body)).status, 403, `${m} ${p}`);
  const me = await as('PATCH', '/api/auth/me', { display_name: 'Vó Maria', email: 'maria@exemplo.com', role: 'admin' });
  assert.equal(me.status, 200);
  assert.deepEqual([me.json.display_name, me.json.role], ['Vó Maria', 'viewer'], 'o papel não muda pela própria conta');
});

await test('travas: último admin não pode ser excluído, desativado nem rebaixado; ninguém exclui ou desativa a si mesmo (400)', async () => {
  const { req, login } = await serve();
  const c = await login(ADMIN.user, ADMIN.password);
  const me = (await req('GET', '/api/auth/me', { cookie: c })).json;
  assert.equal((await req('DELETE', `/api/users/${me.id}`, { cookie: c })).status, 400);
  assert.equal((await req('PATCH', `/api/users/${me.id}`, { cookie: c, body: { is_active: false } })).status, 400);
  assert.equal((await req('PATCH', `/api/users/${me.id}`, { cookie: c, body: { role: 'viewer' } })).status, 400);
  /* pelo próprio computador (sem conta) também não dá para tirar o último admin */
  assert.equal((await req('DELETE', `/api/users/${me.id}`, { from: '127.0.0.1' })).status, 400);
  assert.equal((await req('PATCH', `/api/users/${me.id}`, { from: '127.0.0.1', body: { is_active: false } })).status, 400);
  /* com um segundo admin, rebaixar o primeiro passa; excluir a si mesmo continua proibido */
  const b = await req('POST', '/api/users', { cookie: c, body: { username: 'admin2', password: 'senha-admin-2', role: 'admin', must_change_password: false } });
  assert.equal((await req('PATCH', `/api/users/${me.id}`, { cookie: c, body: { role: 'viewer' } })).status, 200);
  const c2 = await login('admin2', 'senha-admin-2', '127.0.0.7');
  assert.equal((await req('DELETE', `/api/users/${b.json.id}`, { from: '127.0.0.7', cookie: c2 })).status, 400);
  assert.equal((await req('PATCH', `/api/users/${b.json.id}`, { from: '127.0.0.7', cookie: c2, body: { is_active: false } })).status, 400);
});

await test('revogação imediata: desativar ou redefinir a senha derruba as sessões do usuário', async () => {
  const { req, login } = await serve();
  const ca = await login(ADMIN.user, ADMIN.password);
  const u = (await req('POST', '/api/users', { cookie: ca, body: { username: 'joao', password: 'senha-do-joao', role: 'viewer', must_change_password: false } })).json;
  let cv = await login('joao', 'senha-do-joao', '127.0.0.8');
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.8', cookie: cv })).status, 200);
  await req('PATCH', `/api/users/${u.id}`, { cookie: ca, body: { is_active: false } });
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.8', cookie: cv })).status, 401, 'desativado sai na hora');
  assert.equal((await req('POST', '/api/login', { from: '127.0.0.8', body: { user: 'joao', password: 'senha-do-joao' } })).status, 401, 'e não entra de novo');
  await req('PATCH', `/api/users/${u.id}`, { cookie: ca, body: { is_active: true } });
  cv = await login('joao', 'senha-do-joao', '127.0.0.8');
  await req('POST', `/api/users/${u.id}/reset-password`, { cookie: ca, body: { password: 'senha-nova-joao' } });
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.8', cookie: cv })).status, 401, 'senha redefinida sai na hora');
});

await test('troca obrigatória e troca da própria senha: bloqueia o painel até trocar e derruba os outros aparelhos', async () => {
  const { req, login } = await serve();
  const ca = await login(ADMIN.user, ADMIN.password);
  await req('POST', '/api/users', { cookie: ca, body: { username: 'bia', password: 'senha-inicial-1', role: 'viewer' } });
  const c1 = await login('bia', 'senha-inicial-1', '127.0.0.9', 'Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile');
  assert.equal((await req('GET', '/api/auth/me', { from: '127.0.0.9', cookie: c1 })).json.must_change_password, true);
  const blocked = await req('GET', '/api/state', { from: '127.0.0.9', cookie: c1 });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.json.mustChangePassword, true);
  const c2 = await login('bia', 'senha-inicial-1', '127.0.0.10', 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0');
  const sess = await req('GET', '/api/auth/sessions', { from: '127.0.0.9', cookie: c1 });
  assert.equal(sess.json.sessions.length, 2);
  assert.ok(sess.json.sessions.some((s) => s.current && s.device === 'Chrome no Android'));
  assert.equal((await req('POST', '/api/auth/change-password', { from: '127.0.0.9', cookie: c1, body: { currentPassword: 'errada-123', newPassword: 'senha-nova-bia' } })).status, 400);
  assert.equal((await req('POST', '/api/auth/change-password', { from: '127.0.0.9', cookie: c1, body: { currentPassword: 'senha-inicial-1', newPassword: 'curta' } })).status, 400);
  const ch = await req('POST', '/api/auth/change-password', { from: '127.0.0.9', cookie: c1, body: { currentPassword: 'senha-inicial-1', newPassword: 'senha-nova-bia' } });
  assert.equal(ch.status, 200);
  assert.equal(ch.json.user.must_change_password, false);
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.9', cookie: c1 })).status, 200, 'esta sessão continua e libera o painel');
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.10', cookie: c2 })).status, 401, 'a outra sessão caiu');
  /* encerrar uma sessão específica e "encerrar outras sessões" */
  const c3 = await login('bia', 'senha-nova-bia', '127.0.0.11');
  const list = (await req('GET', '/api/auth/sessions', { from: '127.0.0.9', cookie: c1 })).json.sessions;
  const other = list.find((s) => !s.current);
  assert.equal((await req('DELETE', `/api/auth/sessions/${other.id}`, { from: '127.0.0.9', cookie: c1 })).status, 200);
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.11', cookie: c3 })).status, 401);
  await login('bia', 'senha-nova-bia', '127.0.0.12');
  assert.equal((await req('POST', '/api/auth/logout-all', { from: '127.0.0.9', cookie: c1 })).json.closed, 1);
  assert.equal((await req('GET', '/api/auth/sessions', { from: '127.0.0.9', cookie: c1 })).json.sessions.length, 1);
});

await test('modo demonstração: leitura sem login; escrita, comandos e administração continuam protegidos', async () => {
  const { req, login } = await serve();
  const ca = await login(ADMIN.user, ADMIN.password);
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.20' })).status, 401);
  assert.equal((await req('PATCH', '/api/auth/settings', { cookie: ca, body: { allow_public_readonly: true } })).json.allow_public_readonly, true);
  for (const p of ['/', '/app.js', '/api/state', '/api/events', '/api/zones', '/api/heatmap']) assert.equal((await req('GET', p, { from: '127.0.0.20' })).status, 200, p);
  assert.equal((await req('GET', '/api/auth/me', { from: '127.0.0.20' })).json.kind, 'public');
  for (const [m, p] of [['POST', '/api/devices/node1/command'], ['POST', '/api/zones'], ['DELETE', '/api/zones/1'], ['POST', '/api/events/1/ack'],
    ['GET', '/api/users'], ['GET', '/api/auth/settings'], ['GET', '/api/wifi-places'], ['PATCH', '/api/auth/settings'], ['POST', '/api/users']]) {
    assert.equal((await req(m, p, { from: '127.0.0.20', body: {} })).status, 401, `${m} ${p}`);
  }
  await req('PATCH', '/api/auth/settings', { cookie: ca, body: { allow_public_readonly: false } });
  assert.equal((await req('GET', '/api/state', { from: '127.0.0.20' })).status, 401, 'desligado: volta a pedir login');
});

await test('duração da sessão configurável e localhost como admin (ou com login, se DASHBOARD_TRUST_LOCALHOST=0)', async () => {
  const s = await serve();
  const ca = await s.login(ADMIN.user, ADMIN.password);
  await s.req('PATCH', '/api/auth/settings', { cookie: ca, body: { session_ttl_hours: 168 } });
  const r = await s.req('POST', '/api/login', { from: '127.0.0.21', body: ADMIN });
  assert.match(r.headers['set-cookie'][0], /Max-Age=604800/);
  const local = await s.req('GET', '/api/auth/me', { from: '127.0.0.1' });
  assert.deepEqual([local.json.kind, local.json.role], ['local', 'admin']);
  assert.equal((await s.req('GET', '/api/users', { from: '127.0.0.1' })).status, 200);
  assert.equal((await s.req('POST', '/api/auth/change-password', { from: '127.0.0.1', body: {} })).status, 400, 'o próprio computador não tem conta');
  const t = await serve({ trustLocalhost: false });
  assert.equal((await t.req('GET', '/api/state', { from: '127.0.0.1' })).status, 401);
});

await test('broker MQTT com MQTT_USER/MQTT_PASS: recusa sem senha e aceita a placa com as credenciais', async () => {
  const port = 20000 + Math.floor(Math.random() * 20000);
  await startMqtt(hub, { embeddedBroker: true, port, topicPrefix: 'echomap', username: 'echomap', password: 'mqtt-segredo' });
  await new Promise((r) => setTimeout(r, 200));
  const tryConnect = (opts) => new Promise((resolve) => {
    const c = mqtt.connect(`mqtt://127.0.0.1:${port}`, { reconnectPeriod: 0, connectTimeout: 3000, ...opts });
    c.on('connect', () => { c.end(true); resolve(true); });
    c.on('error', () => { c.end(true); resolve(false); });
  });
  assert.equal(await tryConnect({ clientId: 'intruso' }), false);
  assert.equal(await tryConnect({ clientId: 'intruso2', username: 'echomap', password: 'errada' }), false);
  assert.equal(await tryConnect({ clientId: 'echomap-node1-ABCDEF', username: 'echomap', password: 'mqtt-segredo' }), true);
});

for (const s of servers) s.close();
console.log(`${results.length} testes de segurança passaram`);
process.exit(0);
