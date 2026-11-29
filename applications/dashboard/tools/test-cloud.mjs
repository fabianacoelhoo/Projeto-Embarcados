/* Nuvem (EC2): ponte local -> nuvem com fila, horário original (_ts), cópia das áreas críticas,
   assinatura SigV4 do S3 (exemplo oficial da AWS), backup sem chaves fixas e login atrás do Caddy. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../server/db.js';
import { Hub } from '../server/hub.js';
import { clientAddr, createAuth } from '../server/auth.js';
import { createHotspots } from '../server/services/hotspots.js';
import { attachBridgeReceiver, cloudBridgeConfigFromEnv, createCloudBridge, safeUrl } from '../server/services/cloudBridge.js';
import { createS3Backup, s3ConfigFromEnv, signV4 } from '../server/services/s3Backup.js';

const results = [];
const test = async (name, fn) => { await fn(); results.push(name); console.log(`ok ${results.length} - ${name}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'echomap-cloud-'));
const quiet = { log() {}, warn() {} };
const newDb = () => openDb(path.join(dir, `${Math.random().toString(16).slice(2)}.db`));
const hubs = [];
const newHub = (db) => {
  const h = new Hub({ db, config: { persistEveryMs: 1000, retentionDays: 30, pingEveryMs: 5000, offlineAfterMs: 10000, safeZones: [], defaultDeviceId: 'node1' } });
  hubs.push(h);
  return h;
};

/* cliente MQTT de mentira: guarda o que foi publicado e deixa o teste ligar/desligar a conexão */
function fakeMqtt() {
  const client = new EventEmitter();
  client.published = [];
  client.subs = [];
  client.publish = (topic, payload, opts, cb) => { client.published.push({ topic, payload: JSON.parse(payload), qos: opts?.qos }); cb?.(null); };
  client.subscribe = (t) => client.subs.push(t);
  client.end = () => {};
  const lib = { connect: (url, opts) => { client.url = url; client.opts = opts; return client; } };
  return { client, lib };
}

await test('configuração: só liga com CLOUD_MQTT_URL, avisa se falta a senha; usuário/senha não aparecem no endereço mostrado', () => {
  assert.equal(cloudBridgeConfigFromEnv({}).enabled, false);
  const c = cloudBridgeConfigFromEnv({ CLOUD_MQTT_URL: 'wss://echo.exemplo.com/mqtt', MQTT_USER: 'u', MQTT_PASS: 'p' });
  assert.deepEqual([c.enabled, c.username, c.password, c.commands], [true, 'u', 'p', true]);
  assert.equal(safeUrl('mqtts://u:segredo@host:8883'), 'mqtts://host:8883');
  assert.equal(cloudBridgeConfigFromEnv({ CLOUD_MQTT_URL: 'wss://x/mqtt', CLOUD_MQTT_USER: 'echomap' }).problem, 'falta CLOUD_MQTT_PASS no .env');
  assert.match(cloudBridgeConfigFromEnv({ CLOUD_MQTT_URL: 'x.sslip.io' }).problem, /wss:\/\//);
});

await test('ponte: espelha leituras e ocorrências com o horário original; sem conexão guarda na fila', async () => {
  const db = newDb();
  const hub = newHub(db);
  const { client, lib } = fakeMqtt();
  const bridge = createCloudBridge({ hub, config: cloudBridgeConfigFromEnv({ CLOUD_MQTT_URL: 'wss://x/mqtt' }), mqttLib: lib, log: quiet });
  await bridge.start();
  assert.match(client.opts.clientId, /^echomap-ponte-[0-9a-f]{8}$/);
  client.emit('connect');
  hub.ingest({ deviceId: 'node1', channel: 'telemetry', payload: JSON.stringify({ dL: 120, dR: 80 }), source: 'serial' });
  hub.ingest({ deviceId: 'node1', channel: 'events', payload: JSON.stringify({ event: 'NEAR_MISS', side: 'L', value: 22, t: 1000 }), source: 'serial' });
  assert.equal(client.published.length, 2);
  assert.equal(client.published[0].topic, 'echomap/node1/telemetry');
  assert.ok(Number.isFinite(client.published[0].payload._ts));
  assert.equal(client.published[1].qos, 1, 'ocorrência vai com QoS 1');

  client.emit('close'); /* internet caiu: o hub local segue, a ponte guarda */
  hub.ingest({ deviceId: 'node1', channel: 'events', payload: JSON.stringify({ event: 'FALL', value: 3.4, t: 2000 }), source: 'serial' });
  hub.ingest({ deviceId: 'node1', channel: 'telemetry', payload: JSON.stringify({ dL: 90, dR: 70 }), source: 'serial' });
  assert.equal(client.published.length, 2);
  assert.equal(bridge.status().queuedEvents, 1);
  assert.equal(db.eventsInRange({ types: ['NEAR_MISS', 'FALL'], from: 0, to: Date.now() + 1000 }).length, 2, 'o banco local recebeu tudo mesmo sem nuvem');
  bridge._queues.readings[0].ts -= 60000; /* leitura velha: não vale a pena mandar */
  client.emit('connect');
  assert.deepEqual(client.published.slice(2).map((m) => m.payload.event ?? 'leitura'), ['FALL'], 'ocorrência guardada vai; leitura velha é descartada');
  assert.equal(bridge.status().dropped, 1);
  bridge.stop();
});

await test('comandos do painel da nuvem: só locate/haptic/diag chegam à placa (wifi e ping não)', async () => {
  const hub = newHub(newDb());
  const sent = [];
  hub.commandSenders.push((id, cmd) => { sent.push([id, cmd.cmd]); return true; });
  const { client, lib } = fakeMqtt();
  const bridge = createCloudBridge({ hub, config: cloudBridgeConfigFromEnv({ CLOUD_MQTT_URL: 'wss://x/mqtt' }), mqttLib: lib, log: quiet });
  await bridge.start();
  client.emit('connect');
  assert.deepEqual(client.subs, ['echomap/+/cmd']);
  for (const cmd of ['locate', 'wifi', 'ping', 'haptic']) client.emit('message', `echomap/node1/cmd`, Buffer.from(JSON.stringify({ cmd, pattern: 'confirm' })));
  assert.deepEqual(sent, [['node1', 'locate'], ['node1', 'haptic']]);
  bridge.stop();
  const off = createCloudBridge({ hub, config: cloudBridgeConfigFromEnv({ CLOUD_MQTT_URL: 'wss://x/mqtt', CLOUD_BRIDGE_COMMANDS: '0' }), mqttLib: fakeMqtt().lib, log: quiet });
  assert.equal(off.status().commandsEnabled, false);
});

await test('nuvem: _ts vira o horário da ocorrência e a cópia das áreas críticas fica com a célula mais completa', () => {
  const db = newDb();
  const hub = newHub(db);
  const store = createHotspots(db);
  attachBridgeReceiver({ hub, hotspots: store, log: quiet });
  const when = Date.now() - 45000;
  hub.ingest({ deviceId: 'node1', channel: 'events', payload: JSON.stringify({ event: 'IMPACT', value: 5, t: 77, _ts: when }), source: 'mqtt' });
  const evt = db.eventsInRange({ types: ['IMPACT'], from: 0, to: Date.now() })[0];
  assert.equal(evt.ts, when);
  assert.equal(evt.data._ts, undefined, '_ts não vai para o banco');

  store.record({ lat: -8.0633, lon: -34.8711, ts: when, type: 'NEAR_MISS', data: { value: 40, side: 'L' } });
  const cell = store.list()[0].cellId;
  const snap = [{ cellId: cell, eventCount: 5, criticalTtcCount: 2, avgMinDistanceCm: 30, leftHits: 3, rightHits: 2, firstSeen: when - 1e6, lastSeen: when }, { cellId: 'invalido!', eventCount: 3 }];
  hub.emit('bridge', { channel: 'hotspots', payload: Buffer.from(JSON.stringify({ hotspots: snap })) });
  const h = store.list().find((x) => x.cellId === cell);
  assert.deepEqual([h.eventCount, h.criticalTtcCount, h.leftHits], [5, 2, 3]);
  assert.equal(store.count(), 1, 'célula inválida ignorada');
  hub.emit('bridge', { channel: 'hotspots', payload: Buffer.from(JSON.stringify({ hotspots: [{ ...snap[0], eventCount: 2 }] })) });
  assert.equal(store.list()[0].eventCount, 5, 'cópia mais antiga não apaga contagem maior');
});

await test('SigV4: assinatura igual ao exemplo oficial da AWS (GET /test.txt, examplebucket)', () => {
  const { signature, headers } = signV4({
    method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', region: 'us-east-1', amzDate: '20130524T000000Z',
    headers: { range: 'bytes=0-9' }, payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    creds: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
  });
  assert.equal(signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  assert.match(headers.Authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,/);
});

await test('backup S3: PUT assinado com o token temporário do perfil; sem bucket ou com erro, falha sem derrubar nada', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => '' }; };
  const credentials = { get: async () => ({ accessKeyId: 'ASIAEXEMPLO', secretAccessKey: 'x', sessionToken: 'tok' }), region: async () => 'us-east-1' };
  const s3 = createS3Backup({ config: s3ConfigFromEnv({ S3_BACKUP_BUCKET: 'echomap-backup' }), buildBody: () => ({ type: 'FeatureCollection', features: [] }), credentials, fetchFn, now: () => Date.UTC(2026, 11, 12, 15, 0, 0), log: quiet });
  const out = await s3.backup();
  assert.equal(out.ok, true);
  assert.equal(calls[0].url, 'https://echomap-backup.s3.us-east-1.amazonaws.com/echomap/hotspots/echomap-barreiras-2026-12-12T15-00-00Z.geojson');
  assert.equal(calls[0].init.method, 'PUT');
  assert.equal(calls[0].init.headers['x-amz-security-token'], 'tok');
  assert.match(calls[0].init.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=ASIAEXEMPLO\/20261212\/us-east-1\/s3\/aws4_request/);

  const none = createS3Backup({ config: s3ConfigFromEnv({}), buildBody: () => ({}), credentials, fetchFn, log: quiet });
  assert.deepEqual([(await none.backup()).ok, (await none.backup()).configured], [false, false]);
  const denied = createS3Backup({ config: s3ConfigFromEnv({ S3_BACKUP_BUCKET: 'b' }), buildBody: () => ({}), credentials,
    fetchFn: async () => ({ ok: false, status: 403, text: async () => '<Error><Code>AccessDenied</Code></Error>' }), log: quiet });
  const r = await denied.backup();
  assert.equal(r.ok, false);
  assert.match(r.error, /403 \(AccessDenied\)/);
  assert.match(denied.status().lastError, /AccessDenied/);
});

await test('atrás do Caddy (TRUST_PROXY=1): visitante não vira "localhost" e precisa de senha', () => {
  const req = (fwd) => ({ socket: { remoteAddress: '127.0.0.1' }, headers: fwd ? { 'x-forwarded-for': fwd } : {} });
  const auth = createAuth({ dataDir: dir, password: 'SenhaForte#1', trustLocalhost: true });
  process.env.TRUST_PROXY = '1';
  assert.equal(clientAddr(req('2804:14c::1, 10.0.0.1')), '2804:14c::1');
  assert.equal(auth.allowed(req('2804:14c::1')), false, 'celular pelo 4G passando pelo Caddy');
  assert.equal(auth.allowed(req()), true, 'healthcheck do próprio servidor (sem proxy)');
  delete process.env.TRUST_PROXY;
  assert.equal(auth.allowed(req('2804:14c::1')), true, 'sem TRUST_PROXY o cabeçalho é ignorado (comportamento antigo)');
});

for (const h of hubs) { clearInterval(h.watchdog); clearInterval(h.pinger); clearInterval(h.purger); }
console.log(`${results.length} testes da nuvem passaram`);
