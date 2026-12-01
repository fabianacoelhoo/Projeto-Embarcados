import crypto from 'node:crypto';
import net from 'node:net';
import * as aedesModule from 'aedes';
import mqtt from 'mqtt';

/* Topicos aceitos:
     <prefixo>/<deviceId>/<canal>   ex.: echomap/node1/telemetry, echomap/node1/events, echomap/node1/location
     <prefixo>/<canal>              ex.: echomap/telemetry (usa o defaultDeviceId)
   Canais: telemetry | events | location | imu | status (outros sao aceitos e guardados como 'other'). */
function parseTopic(topic, prefix) {
  const parts = topic.split('/').filter(Boolean);
  if (parts[0] === prefix) parts.shift();
  if (parts.length >= 2) return { deviceId: parts[0], channel: parts.slice(1).join('/') };
  return { deviceId: null, channel: parts[0] ?? 'telemetry' };
}

/* aedes 1.x: `await Aedes.createBroker()`; aedes 0.x: a exportacao padrao era a fabrica */
async function createBroker() {
  if (aedesModule.Aedes?.createBroker) return aedesModule.Aedes.createBroker();
  return aedesModule.default();
}

/* mensagens da ponte local -> nuvem que não são de uma placa (ex.: echomap/_bridge/hotspots) */
const BRIDGE_ID = '_bridge';
export const isBridgeClient = (id) => /^echomap-ponte-[0-9a-f]{8}$/i.test(id ?? '');

/* Devolve { status(), handleStream(stream) }: handleStream liga um WebSocket (wss://host/mqtt) ao
   broker embutido, para a ponte e clientes atrás de firewall que bloqueia a porta 1883. */
export async function startMqtt(hub, cfg) {
  const prefix = cfg.topicPrefix;

  if (cfg.embeddedBroker) {
    const broker = await createBroker();
    /* com MQTT_USER/MQTT_PASS: so entra quem tiver as credenciais (a placa usa as do secrets.h).
       Sem elas o broker fica aberto na rede local, como antes (aviso no terminal). */
    if (cfg.username) {
      const want = Buffer.from(`${cfg.username}\n${cfg.password ?? ''}`);
      broker.authenticate = (client, username, password, done) => {
        const got = Buffer.from(`${username ?? ''}\n${password ? password.toString() : ''}`);
        const ok = got.length === want.length && crypto.timingSafeEqual(got, want);
        if (!ok) console.warn(`[MQTT] Recusado: ${client?.id ?? '?'} com usuario/senha errados`);
        done(null, ok);
      };
    }
    /* so o servidor manda comandos para a placa: um cliente qualquer da rede nao pode publicar em .../cmd
       (o servidor publica direto no broker, sem passar por aqui) */
    broker.authorizePublish = (client, packet, done) => {
      if (client && packet.topic.endsWith('/cmd')) {
        console.warn(`[MQTT] Recusado: ${client.id} tentou publicar em ${packet.topic}`);
        return done(new Error('somente o servidor envia comandos'));
      }
      done(null);
    };
    const server = net.createServer((socket) => {
      /* sem Nagle: comandos e pings para a placa saem na hora, sem esperar juntar bytes */
      socket.setNoDelay(true);
      broker.handle(socket);
    });
    /* "::" atende IPv4 e IPv6 na mesma porta; sem IPv6 na máquina, volta para 0.0.0.0 */
    let listening = null;
    server.on('listening', () => {
      listening = server.address().address;
      console.log(`[MQTT] Broker embutido ouvindo em ${listening === '::' ? '[::] (IPv4 + IPv6)' : listening}:${cfg.port}${cfg.websocket !== false ? ' e em /mqtt (WebSocket)' : ''}`);
    });
    server.on('error', (err) => {
      if (listening == null && server.address() == null && ['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(err.code)) return server.listen(cfg.port, '0.0.0.0');
      console.error(`[MQTT] Erro no broker: ${err.message}`);
    });
    server.listen(cfg.port, cfg.host ?? '::');

    /* o firmware usa clientId "echomap-<id>-XXXXXX": quando a ultima conexao de uma placa cai,
       ela fica offline na hora, sem esperar o tempo limite (a contagem cobre reconexao rapida) */
    const deviceOf = (c) => /^echomap-(.+)-[0-9A-F]{6}$/i.exec(c?.id ?? '')?.[1];
    const links = new Map();
    broker.on('client', (c) => {
      console.log(`[MQTT] Cliente conectado: ${c.id}`);
      const id = deviceOf(c);
      if (id) links.set(id, (links.get(id) ?? 0) + 1);
    });
    broker.on('clientDisconnect', (c) => {
      console.log(`[MQTT] Cliente desconectado: ${c.id}`);
      const id = deviceOf(c);
      if (!id) return;
      const left = Math.max(0, (links.get(id) ?? 1) - 1);
      links.set(id, left);
      if (left === 0) hub.linkDown(id);
    });
    broker.on('publish', (packet, client) => {
      if (!client || packet.topic.startsWith('$SYS') || packet.topic.endsWith('/cmd')) return;
      const { deviceId, channel } = parseTopic(packet.topic, prefix);
      if (deviceId === BRIDGE_ID) {
        if (isBridgeClient(client.id)) hub.emit('bridge', { channel, payload: packet.payload, clientId: client.id });
        return;
      }
      hub.ingest({ deviceId, channel, payload: packet.payload, source: 'mqtt' });
    });

    hub.commandSenders.push((deviceId, command) => {
      broker.publish({ topic: `${prefix}/${deviceId}/cmd`, payload: Buffer.from(JSON.stringify(command)), qos: 0, retain: false }, () => {});
      return (links.get(deviceId) ?? 0) > 0; /* a placa estava conectada ao broker? */
    });
    return {
      handleStream: cfg.websocket !== false ? (stream) => broker.handle(stream) : null,
      status: () => ({
        mode: 'embedded',
        listening: listening != null,
        port: cfg.port,
        auth: Boolean(cfg.username),
        websocket: cfg.websocket !== false,
        clients: broker.connectedClients ?? null,
        devicesConnected: [...links.values()].filter((n) => n > 0).length,
        bridgeConnected: [...(broker.clients ? Object.keys(broker.clients) : [])].some(isBridgeClient),
      }),
      /* desligamento limpo: para de aceitar conexões e encerra os clientes (placas e ponte) */
      close: () => new Promise((resolve) => { server.close(); broker.close(() => resolve()); }),
    };
  }

  if (cfg.externalUrl) {
    const client = mqtt.connect(cfg.externalUrl, {
      clientId: `echomap-dashboard-${Math.random().toString(16).slice(2, 8)}`,
      ...(cfg.username ? { username: cfg.username, password: cfg.password } : {}),
    });
    client.on('connect', () => {
      console.log(`[MQTT] Conectado ao broker externo ${cfg.externalUrl}`);
      client.subscribe(`${prefix}/#`);
    });
    client.on('error', (err) => console.error(`[MQTT] ${err.message}`));
    client.on('message', (topic, payload) => {
      if (topic.endsWith('/cmd')) return;
      const { deviceId, channel } = parseTopic(topic, prefix);
      if (deviceId === BRIDGE_ID) { hub.emit('bridge', { channel, payload }); return; }
      hub.ingest({ deviceId, channel, payload, source: 'mqtt' });
    });
    hub.commandSenders.push((deviceId, command) => client.publish(`${prefix}/${deviceId}/cmd`, JSON.stringify(command)));
    return {
      handleStream: null,
      status: () => ({ mode: 'external', listening: client.connected, url: cfg.externalUrl.replace(/\/\/[^@/]*@/, '//') }),
      close: () => new Promise((resolve) => client.end(false, {}, () => resolve())),
    };
  }
  return { handleStream: null, status: () => ({ mode: 'off', listening: false }), close: async () => {} };
}
