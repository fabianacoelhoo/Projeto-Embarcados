/* Testes da senha do painel e das zonas seguras (sem rede, sem placa): npm test */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAuth } from '../server/auth.js';
import { createZones, validateZone } from '../server/zones.js';
import { openDb } from '../server/db.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echomap-test-'));
let n = 0;
const test = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };
const quiet = { log() {}, warn() {} };
const reqFrom = (addr, cookie) => ({ socket: { remoteAddress: addr }, headers: cookie ? { cookie } : {} });

test('sem DASHBOARD_PASS: gera a senha do admin uma vez e a mesma vale depois (instalações antigas)', () => {
  const a = createAuth({ dataDir: dir, log: quiet });
  assert.match(a.password, /^[a-z2-9]{4}-[a-z2-9]{4}$/);
  assert.equal(a.user, 'admin');
  const b = createAuth({ dataDir: dir, log: quiet }); /* outro banco vazio: reaproveita data/auth.json */
  assert.equal(b.password, a.password);
  assert.equal(b.login(reqFrom('192.168.1.40'), a.password, 'admin').ok, true);
  /* teclado do celular põe a primeira letra em maiúscula: a senha gerada aceita */
  assert.equal(b.login(reqFrom('192.168.1.40'), a.password[0].toUpperCase() + a.password.slice(1), 'admin').ok, true);
});

test('localhost entra direto como admin; outro aparelho precisa de sessão', () => {
  const a = createAuth({ dataDir: dir, password: 'Senha-Teste-1', log: quiet });
  assert.equal(a.identify(reqFrom('127.0.0.1')).role, 'admin');
  assert.equal(a.allowed(reqFrom('::ffff:127.0.0.1')), true);
  assert.equal(a.allowed(reqFrom('192.168.1.20')), false);
});

test('login certo gera sessão válida; cookie forjado não entra; senha configurada diferencia maiúsculas', () => {
  const a = createAuth({ dataDir: dir, password: 'Senha-Teste-1', log: quiet });
  assert.equal(a.login(reqFrom('192.168.1.22'), 'senha-teste-1', 'admin').status, 401);
  const out = a.login(reqFrom('192.168.1.21'), 'Senha-Teste-1', 'admin');
  assert.equal(out.ok, true);
  assert.doesNotMatch(JSON.stringify(out.user), /hash|salt|scrypt/);
  const cookie = out.cookie.split(';')[0];
  assert.equal(a.identify(reqFrom('192.168.1.21', cookie)).user.username, 'admin');
  assert.equal(a.allowed(reqFrom('192.168.1.21', 'echomap_sess=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')), false);
});

test('5 senhas erradas bloqueiam o aparelho e o usuário por 5 min (429)', () => {
  const a = createAuth({ dataDir: dir, password: 'abcd-efgh-123', log: quiet });
  const r = reqFrom('192.168.1.30');
  for (let i = 0; i < 5; i += 1) assert.equal(a.login(r, 'x', 'admin').status, 401);
  const blocked = a.login(r, 'abcd-efgh-123', 'admin');
  assert.equal(blocked.status, 429);
  assert.match(blocked.error, /5 min/);
  /* o usuário também fica bloqueado de outro aparelho; outro usuário não */
  assert.equal(a.login(reqFrom('192.168.1.31'), 'abcd-efgh-123', 'admin').status, 429);
});

test('auth desligada libera todo mundo', () => {
  assert.equal(createAuth({ dataDir: dir, enabled: false, log: quiet }).allowed(reqFrom('10.0.0.5')), true);
});

test('validacao das zonas', () => {
  assert.ok(validateZone({ name: 'Casa', lat: -8.109656, lon: -34.906301, radiusM: 100 }).zone);
  assert.ok(validateZone({ name: '', lat: 0, lon: 0, radiusM: 100 }).error);
  assert.ok(validateZone({ name: 'X', lat: 95, lon: 0, radiusM: 100 }).error);
  assert.ok(validateZone({ name: 'X', lat: 0, lon: 0, radiusM: 10 }).error);
});

test('zonas: nascem do config, persistem no banco e avisam a cada mudanca', () => {
  const zdir = path.join(dir, 'z');
  const db = openDb(path.join(zdir, 'echomap.db'));
  const changes = [];
  const z = createZones({ db, dataDir: zdir, initial: [{ name: 'Casa', lat: -8.109656, lon: -34.906301, radiusM: 100 }], onChange: (l) => changes.push(l.length) });
  assert.equal(z.list().length, 1);
  assert.equal(z.list()[0].type, 'fixed');
  assert.equal(changes.length, 0);
  const { zone } = z.add({ name: 'Escola', lat: -8.11, lon: -34.9, radiusM: 200 });
  assert.equal(z.update(zone.id, { radiusM: 300 }).zone.radiusM, 300);
  assert.equal(createZones({ db, dataDir: zdir, initial: [] }).list().length, 2); /* lido do banco, nao do config */
  assert.equal(z.remove(zone.id).ok, true);
  assert.equal(z.remove('nao-existe').status, 404);
  assert.deepEqual(changes, [2, 2, 1]);
  db.raw.close();
});

test('zonas: o data/zones.json da versao anterior e importado uma vez para o banco', () => {
  const zdir = path.join(dir, 'antigo');
  fs.mkdirSync(zdir, { recursive: true });
  fs.writeFileSync(path.join(zdir, 'zones.json'), JSON.stringify([{ id: 'ab12cd34', name: 'Casa', lat: -8.109656, lon: -34.906301, radiusM: 100 }]));
  const db = openDb(path.join(zdir, 'echomap.db'));
  const z = createZones({ db, dataDir: zdir, initial: [{ name: 'Outra', lat: 1, lon: 1, radiusM: 50 }] });
  assert.deepEqual(z.list().map((x) => [x.id, x.name]), [['ab12cd34', 'Casa']]);
  assert.ok(fs.existsSync(path.join(zdir, 'zones.json.importado')) && !fs.existsSync(path.join(zdir, 'zones.json')));
  db.raw.close();
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${n} testes do painel passaram`);
