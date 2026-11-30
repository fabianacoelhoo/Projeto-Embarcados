/* Ponte local -> nuvem (opcional, só com CLOUD_MQTT_URL no .env do notebook).

   O servidor local continua sendo a fonte da verdade: recebe a placa pelo cabo USB ou pelo Wi-Fi,
   grava no SQLite local e mostra o painel local. Em paralelo, esta ponte espelha cada leitura e cada
   ocorrência para o broker MQTT do servidor na nuvem (EC2), que processa tudo como se a placa
   estivesse ligada direto nele: o painel da AWS mostra o mesmo ao vivo, pelo 4G de qualquer celular.

   Zero risco para a demonstração:
   - nada aqui é aguardado pelo hub: publicar é "dispare e esqueça" e qualquer erro só vira aviso;
   - sem internet (ou com o Learner Lab pausado), ocorrências ficam numa fila (até 2000, com o horário
     original em _ts) e leituras recentes num buffer curto; quando a conexão volta, as ocorrências vão
     primeiro e leituras com mais de 30 s são descartadas (o mapa ao vivo não precisa delas);
   - o painel local nunca espera a nuvem.

   Por padrão usa wss://<host>/mqtt (porta 443, passa por quase qualquer Wi-Fi de evento). Também
   aceita mqtt://<host>:1883. Comandos vindos do painel da nuvem (vibrar para localizar, testar
   padrão háptico, diagnóstico) chegam à placa pelo notebook se CLOUD_BRIDGE_COMMANDS=1. */
import crypto from 'node:crypto';

export const BRIDGE_COMMANDS = new Set(['locate', 'haptic', 'diag']);
const READING_MAX_AGE_MS = 30000;

export function cloudBridgeConfigFromEnv(env = process.env) {
  const url = String(env.CLOUD_MQTT_URL ?? '').trim();
  const username = env.CLOUD_MQTT_USER || env.MQTT_USER || undefined;
  const password = env.CLOUD_MQTT_PASS || env.MQTT_PASS || undefined;
  /* com usuário e sem senha a nuvem sempre recusaria: avisa em vez de tentar a cada 5 s */
  const problem = !url ? null
    : !/^(wss?|mqtts?):\/\//i.test(url) ? 'CLOUD_MQTT_URL deve começar com wss:// (ou mqtt://)'
      : username && !password ? 'falta CLOUD_MQTT_PASS no .env' : null;
  return {
    enabled: Boolean(url),
    problem,
    url,
    username,
    password,
    prefix: env.CLOUD_TOPIC_PREFIX || 'echomap',
    commands: env.CLOUD_BRIDGE_COMMANDS !== '0',
    eventQueueMax: Number(env.CLOUD_QUEUE_MAX) > 0 ? Number(env.CLOUD_QUEUE_MAX) : 2000,
    readingQueueMax: 300,
    snapshotEveryMs: 5 * 60000,
  };
}

/* endereço sem usuário/senha, para mostrar no painel e no terminal */
export const safeUrl = (u) => String(u ?? '').replace(/\/\/[^@/]*@/, '//');

export function createCloudBridge({ hub, hotspots = null, config, mqttLib = null, log = console, now = () => Date.now() }) {
  const cfg = config;
  const state = {
    enabled: cfg.enabled, url: safeUrl(cfg.url), connected: false, connectedAt: null, lastError: cfg.problem ?? null, problem: cfg.problem ?? null,
    sent: 0, dropped: 0, commands: 0, snapshots: 0,
  };
  const events = []; /* ocorrências esperando conexão (nunca descartadas antes de eventQueueMax) */
  const readings = []; /* leituras recentes */
  let client = null;
  let timer = null;
  let lastWarn = 0;

  const warn = (msg) => {
    state.lastError = msg;
    if (now() - lastWarn > 30000) { lastWarn = now(); log.warn?.(`[NUVEM] ${msg}`); }
  };

  const topicOf = (m) => `${cfg.prefix}/${m.deviceId}/${m.channel || 'telemetry'}`;

  function publish(m) {
    const payload = JSON.stringify({ ...m.data, _ts: m.ts });
    const qos = m.kind === 'event' ? 1 : 0;
    client.publish(topicOf(m), payload, { qos }, (err) => {
      if (!err) { state.sent += 1; return; }
      if (m.kind === 'event') enqueue(m); /* volta para a fila: chega quando a conexão voltar */
    });
  }

  function enqueue(m) {
    const q = m.kind === 'event' ? events : readings;
    const max = m.kind === 'event' ? cfg.eventQueueMax : cfg.readingQueueMax;
    q.push(m);
    while (q.length > max) { q.shift(); state.dropped += 1; }
  }

  function flush() {
    if (!state.connected) return;
    while (events.length && state.connected) publish(events.shift());
    const fresh = now() - READING_MAX_AGE_MS;
    while (readings.length && state.connected) {
      const m = readings.shift();
      if (m.ts >= fresh) publish(m); else state.dropped += 1;
    }
  }

  function sendSnapshot() {
    if (!state.connected || !hotspots) return;
    try {
      const list = hotspots.list({ limit: 5000 });
      client.publish(`${cfg.prefix}/_bridge/hotspots`, JSON.stringify({ ts: now(), hotspots: list }), { qos: 1 });
      state.snapshots += 1;
    } catch (err) {
      warn(`não consegui enviar as áreas críticas: ${err.message}`);
    }
  }

  /* chamado a cada mensagem que o hub aceitou (placa no cabo ou no Wi-Fi local) */
  function onRaw(m) {
    if (!cfg.enabled || m.kind === 'pong' || String(m.deviceId).startsWith('_')) return;
    if (state.connected && !events.length) publish(m);
    else enqueue(m);
  }

  function onCommand(topic, payload) {
    if (!cfg.commands) return;
    const parts = topic.split('/');
    const deviceId = parts[parts.length - 2];
    let cmd;
    try { cmd = JSON.parse(payload.toString()); } catch { return; }
    if (!cmd || !BRIDGE_COMMANDS.has(cmd.cmd)) return; /* ping, wifi e server ficam só no painel local */
    state.commands += 1;
    log.log?.(`[NUVEM] Comando do painel da nuvem para ${deviceId}: ${cmd.cmd}`);
    try { hub.sendCommand(deviceId, cmd); } catch (err) { warn(`comando ${cmd.cmd} falhou: ${err.message}`); }
  }

  async function start() {
    if (!cfg.enabled) return;
    if (cfg.problem) { log.warn?.(`[NUVEM] Ponte não iniciada: ${cfg.problem}.`); return; }
    hub.on('raw', onRaw);
    let mqtt = mqttLib;
    if (!mqtt) mqtt = (await import('mqtt')).default;
    client = mqtt.connect(cfg.url, {
      clientId: `echomap-ponte-${crypto.randomBytes(4).toString('hex')}`,
      username: cfg.username, password: cfg.password,
      reconnectPeriod: 5000, connectTimeout: 8000, keepalive: 30, clean: true,
      queueQoS0: false, /* a fila é nossa (com descarte de leituras velhas) */
      protocolVersion: 4,
    });
    client.on('connect', () => {
      state.connected = true;
      state.connectedAt = now();
      state.lastError = null;
      log.log?.(`[NUVEM] Ponte conectada a ${state.url}${events.length ? ` (enviando ${events.length} ocorrências guardadas)` : ''}`);
      if (cfg.commands) client.subscribe(`${cfg.prefix}/+/cmd`, { qos: 0 });
      flush();
      sendSnapshot();
    });
    client.on('message', onCommand);
    client.on('close', () => {
      if (state.connected) log.warn?.('[NUVEM] Ponte desconectada; o painel local segue normal e as ocorrências ficam na fila.');
      state.connected = false;
    });
    client.on('offline', () => { state.connected = false; });
    client.on('error', (err) => warn(`${err.message} (tentando de novo a cada 5 s)`));
    timer = setInterval(sendSnapshot, cfg.snapshotEveryMs);
    timer.unref?.();
  }

  function stop() {
    hub.off?.('raw', onRaw);
    if (timer) clearInterval(timer);
    if (client) client.end(true);
    state.connected = false;
  }

  const status = () => ({ ...state, queuedEvents: events.length, queuedReadings: readings.length, commandsEnabled: cfg.commands });
  return { start, stop, status, flush, _queues: { events, readings } };
}

/* lado da nuvem: recebe a cópia das áreas críticas mandada pela ponte */
export function attachBridgeReceiver({ hub, hotspots, onChange = () => {}, log = console }) {
  hub.on('bridge', ({ channel, payload }) => {
    if (channel !== 'hotspots' || !hotspots?.mergeSnapshot) return;
    try {
      const body = JSON.parse(payload.toString());
      const n = hotspots.mergeSnapshot(body.hotspots ?? []);
      if (n) { log.log?.(`[NUVEM] ${n} áreas críticas atualizadas pela ponte local.`); onChange(n); }
    } catch (err) {
      log.warn?.(`[NUVEM] Cópia de áreas críticas inválida: ${err.message}`);
    }
  });
}
