/* Ponto de entrada: abre o banco, liga as fontes de dados (MQTT e cabo USB), o app HTTP e o WebSocket. */
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import config, { ROOT, VERSION } from './config.js';
import { openDb } from './db.js';
import { Hub } from './hub.js';
import { startMqtt } from './sources/mqtt.js';
import { SerialManager } from './sources/serial.js';
import { startDiscovery } from './discovery.js';
import { createAuth } from './auth.js';
import { createZones } from './zones.js';
import { createApp, localIps } from './app.js';
import { attachHotspots } from './services/hotspots.js';
import os from 'node:os';
import { createWebSocketStream } from 'ws';
import { createEmailNotifier, emailConfigFromEnv } from './services/emailNotifier.js';
import { attachBridgeReceiver, cloudBridgeConfigFromEnv, createCloudBridge } from './services/cloudBridge.js';
import { createS3Backup, s3ConfigFromEnv } from './services/s3Backup.js';
import { toGeoJSON } from './services/hotspots.js';

const db = openDb(config.dbFile);
const hub = new Hub({ db, config });
const usb = new SerialManager(hub, config.serial);
hub.commandSenders.push((deviceId, command) => usb.send(deviceId, command));

const dataDir = path.dirname(config.dbFile);
/* senha do painel para outros aparelhos (no próprio computador abre direto) */
const auth = createAuth({
  db,
  dataDir,
  password: config.auth?.password || null,
  user: config.auth?.user || null,
  resetAdmin: Boolean(config.auth?.resetAdmin),
  enabled: config.auth?.enabled !== false,
  trustLocalhost: config.auth?.trustLocalhost !== false,
  secure: Boolean(config.auth?.secureCookie),
});

let wss = null;
const broadcast = (msg) => {
  if (!wss) return;
  const text = JSON.stringify(msg);
  for (const client of wss.clients) if (client.readyState === 1) client.send(text);
};

/* zonas seguras (fixas e âncoras rápidas) no SQLite; o data/zones.json antigo é importado uma vez */
const zones = createZones({
  db,
  dataDir,
  initial: config.safeZones ?? [],
  onChange: (list) => { config.safeZones = list; hub.resetZones(); broadcast({ type: 'zones', zones: list }); },
});
config.safeZones = zones.list();
hub.zones = zones;

/* areas de alta colisao: cada NEAR_MISS/IMPACT com GPS atualiza a celula e avisa o painel */
const hotspots = attachHotspots({ hub, db, onUpdate: (h) => broadcast({ type: 'hotspot', hotspot: h }) });

/* alertas criticos por e-mail (queda, SOS, saida de zona): fila assincrona, nunca trava o servidor */
const email = createEmailNotifier({
  db,
  config: emailConfigFromEnv(process.env),
  deviceOf: (id) => {
    const d = hub.devices.get(id);
    return d ? { name: d.name, online: d.online, source: d.source, battery: d.latest?.status?.battery ?? null } : {};
  },
  whereOf: (id, evt) => {
    const d = hub.devices.get(id);
    const indoor = d ? hub.indoorOf(d) : null;
    if (indoor) return { indoorPlace: indoor.placeName, lat: indoor.lat ?? null, lon: indoor.lon ?? null };
    if (evt?.data?.lat != null && (evt.data.lon ?? evt.data.lng) != null) return { lat: evt.data.lat, lon: evt.data.lon ?? evt.data.lng, ageS: 0 };
    const loc = d?.latest?.location;
    return loc?.lat != null ? { lat: loc.lat, lon: loc.lon, ageS: Math.round((Date.now() - loc.ts) / 1000) } : null;
  },
});
hub.on('event', (e) => email.onEvent(e));

/* ponte local -> nuvem (só com CLOUD_MQTT_URL): espelha tudo para a EC2 sem nunca travar o painel local */
const cloud = createCloudBridge({ hub, hotspots, config: cloudBridgeConfigFromEnv(process.env) });
cloud.start().catch((err) => console.warn(`[NUVEM] Ponte não iniciou: ${err.message}`));
/* lado da nuvem: aceita a cópia das áreas críticas enviada pela ponte */
attachBridgeReceiver({ hub, hotspots, onChange: () => broadcast({ type: 'hotspot', hotspot: null }) });

/* cópia das áreas críticas no S3 (só com S3_BACKUP_BUCKET; credenciais do LabInstanceProfile) */
const s3cfg = s3ConfigFromEnv(process.env);
const s3 = s3cfg.bucket ? createS3Backup({ config: s3cfg, buildBody: () => toGeoJSON(hotspots.list({ limit: 5000 })) }) : null;
s3?.start();

let mqttCtl = null;
const startedAt = Date.now();
let server = null;
/* GET /api/health: o que o healthcheck do Docker e o checklist da Mostra precisam saber */
const health = () => {
  const addr = server?.address?.();
  const v6 = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv6' && !i.internal && !/^fe80/i.test(i.address));
  const mq = mqttCtl?.status?.() ?? { listening: false };
  return {
    status: 'ok',
    mode: config.mode,
    uptime: Math.round((Date.now() - startedAt) / 1000),
    mqttConnected: Boolean(mq.listening),
    mqtt: mq,
    ipStack: {
      listen: addr ? `${addr.family === 'IPv6' ? `[${addr.address}]` : addr.address}:${addr.port}` : null,
      dualStack: addr?.address === '::',
      ipv6Global: v6.length > 0,
    },
    dbHotspotsCount: hotspots.count(),
    devicesOnline: hub.listDevices().filter((d) => d.online).length,
    cloudBridge: (({ enabled, connected, url, queuedEvents, sent, lastError, problem }) => ({ enabled, connected, url, queuedEvents, sent, lastError, problem }))(cloud.status()),
    s3Backup: s3 ? { configured: true, last: s3.status().last?.ts ?? null } : { configured: false },
    version: VERSION,
  };
};

const app = createApp({ config, db, hub, usb, auth, zones, hotspots, email, broadcast, cloud, s3, health });

/* ---------------- WebSocket (tempo real) ---------------- */
/* noDelay: atualizacoes pequenas e frequentes saem na hora; sem compressao por mensagem (custa mais do que economiza) */
server = http.createServer({ noDelay: true }, app);
/* um só tratador de "upgrade": /ws é o painel (com a mesma regra de senha) e /mqtt é o broker por
   WebSocket (para a ponte e redes que bloqueiam a porta 1883; usuário/senha MQTT como na 1883) */
wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
const mqttWss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url ?? '/', 'http://x').pathname;
  if (pathname === '/ws') {
    const who = auth.identify(req);
    /* sem login, ou com troca de senha pendente: nada de dados em tempo real */
    if (!who || (who.kind === 'user' && Number(who.user.must_change_password))) { socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  } else if (pathname === '/mqtt' && mqttCtl?.handleStream) {
    mqttWss.handleUpgrade(req, socket, head, (ws) => mqttCtl.handleStream(createWebSocketStream(ws)));
  } else {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
  }
});

hub.on('reading', (r) => broadcast({ type: 'reading', ...r }));
hub.on('event', (e) => broadcast({ type: 'event', event: e }));
hub.on('eventUpdated', (e) => broadcast({ type: 'eventUpdated', event: e }));
hub.on('device', (d) => broadcast({ type: 'device', device: d }));
hub.on('log', (l) => broadcast({ type: 'log', ...l }));
usb.on('state', (s) => broadcast({ type: 'serial', serial: s }));
hub.on('event', (e) => console.log(`[EVENTO] ${e.deviceId} ${e.type} (${e.severity}) ${JSON.stringify(e.data)}`));

/* ---------------- Fontes de dados ---------------- */
startMqtt(hub, config.mqtt).then((ctl) => { mqttCtl = ctl; }).catch((err) => {
  console.error(`[MQTT] Nao foi possivel iniciar o broker: ${err.message}`);
  process.exit(1);
});
usb.start().catch((err) => console.warn(`[USB] ${err.message}`));

/* âncoras rápidas vencidas: a cada 60 s saem das zonas e entram na linha do tempo */
setInterval(() => {
  for (const z of zones.expire(Date.now())) hub.addEvent(z.deviceId ?? config.defaultDeviceId, 'ANCHOR_EXPIRED', { zone: z.name, lat: z.lat, lon: z.lon });
}, 60000).unref();

const onListening = () => {
  const a = server.address();
  console.log(`[HTTP] Dashboard em http://localhost:${config.httpPort}${a?.address === '::' ? ' (IPv4 + IPv6)' : ''}${config.mode === 'cloud' ? ' - modo nuvem' : ''}`);
  const ips = localIps();
  if (auth.enabled) {
    const local = auth.trustLocalhost ? 'Neste computador o painel abre direto (como administrador). ' : '';
    /* a senha gerada aparece aqui enquanto não for trocada; a definida no .env nunca é impressa */
    const pass = auth.password ? `a senha: ${auth.password}` : auth.fromConfig ? 'a senha do DASHBOARD_PASS' : 'a senha definida em Conta e acesso';
    console.log(`[SENHA] ${local}Em outro aparelho: usuário "${auth.user}" e ${pass}. ${auth.userCount()} usuário(s) cadastrado(s); gerencie no menu do usuário > Conta e acesso.`);
  }
  if (ips.length) console.log(`[INFO] IPs desta máquina: ${ips.join(', ')} (só precisa deles se a placa usar IP fixo em vez de "auto")`);
  const em = email.status({ local: true });
  console.log(`[EMAIL] Alertas por e-mail: ${em.mode === 'disabled' ? 'desativados (EMAIL_ENABLED=1 no .env)' : `${em.mode === 'mock' ? 'modo teste (mock)' : `ativos via ${em.provider}`} para ${em.recipients.join(', ') || '(ninguém)'}${em.problems.length ? ` - falta: ${em.problems.join('; ')}` : ''}`}`);
  console.log(config.mqtt.username ? '[MQTT] Broker com usuário e senha (MQTT_USER/MQTT_PASS).' : '[MQTT] Broker aberto na rede local (defina MQTT_USER e MQTT_PASS no .env para exigir senha).');
  const cs = cloud.status();
  if (cs.enabled && !cs.problem) console.log(`[NUVEM] Ponte local -> nuvem ligada para ${cs.url} (o painel local não depende dela).`);
  else if (!cs.enabled && config.mode !== 'cloud') console.log('[NUVEM] Ponte para a nuvem desligada (preencha CLOUD_MQTT_URL, CLOUD_MQTT_USER e CLOUD_MQTT_PASS no .env para espelhar na AWS).');
  if (s3) console.log(`[S3] Cópia das áreas críticas em s3://${s3cfg.bucket}/${s3cfg.prefix}${s3cfg.everyMs ? ` a cada ${s3cfg.everyMs / 3600000} h` : ' (só pelo botão do Mapa)'}.`);
  if (config.mqtt.embeddedBroker) stopDiscovery = startDiscovery(config.discovery, { mqttPort: config.mqtt.port, httpPort: config.httpPort });
};
let stopDiscovery = null;
/* HOST=:: na nuvem; sem HOST o Node escolhe (dual-stack quando a máquina tem IPv6) */
server.once('listening', onListening);
server.on('error', (err) => {
  /* máquina sem IPv6 (alguns Wi-Fi/VMs): HOST=:: volta para 0.0.0.0 em vez de derrubar o servidor */
  if (config.host === '::' && !server.listening && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(err.code)) {
    console.warn('[HTTP] Esta máquina não tem IPv6; escutando só em IPv4 (0.0.0.0).');
    return server.listen(config.httpPort, '0.0.0.0');
  }
  console.error(`[HTTP] ${err.message}`);
  process.exit(1);
});
if (config.host) server.listen(config.httpPort, config.host);
else server.listen(config.httpPort);

/* ---------------- Desligamento limpo ---------------- */
/* docker stop (SIGTERM) e Ctrl+C (SIGINT): fecha as conexões e o banco antes de sair, em vez de o Docker
   matar o processo depois de 10 s com o WAL do SQLite aberto. Se algo travar, sai à força em 5 s. */
let stopping = false;
const shutdown = async (signal) => {
  if (stopping) return;
  stopping = true;
  console.log(`[HTTP] ${signal} recebido: encerrando...`);
  setTimeout(() => { console.warn('[HTTP] Encerramento demorou mais de 5 s; saindo assim mesmo.'); process.exit(1); }, 5000).unref();
  try {
    clearInterval(hub.watchdog); clearInterval(hub.pinger); clearInterval(hub.purger);
    stopDiscovery?.();
    usb.stop();
    cloud.stop();
    s3?.stop();
    for (const ws of [...wss.clients, ...mqttWss.clients]) ws.terminate();
    server.closeAllConnections?.();
    await Promise.all([new Promise((resolve) => server.close(() => resolve())), mqttCtl?.close?.()]);
    db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.raw.close();
  } catch (err) {
    console.error(`[HTTP] Erro ao encerrar: ${err.message}`);
  }
  process.exit(0);
};
process.once('SIGTERM', () => shutdown('SIGTERM'));
process.once('SIGINT', () => shutdown('SIGINT'));

export { ROOT };
