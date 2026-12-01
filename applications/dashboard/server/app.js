/* Monta o app HTTP (Express) com o login e todas as rotas da API.
   Separado do index.js para os testes subirem o app sem broker MQTT nem cabo USB. */
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { ROOT } from './config.js';
import { clientAddr, isLocalAddr } from './auth.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerConnectionRoutes } from './routes/connection.js';
import { registerPlaceRoutes } from './routes/places.js';
import { registerHotspotRoutes } from './routes/hotspots.js';
import { registerEmailRoutes } from './routes/email.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerUserRoutes } from './routes/users.js';

export const localIps = () => Object.values(os.networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

/* ctx: { config, db, hub, usb, auth, zones, broadcast } */
export function createApp(ctx) {
  const { config, auth, zones, db, usb } = ctx;
  /* pedidos vindos do próprio computador (o navegador do PC) */
  ctx.isLocal = (req) => isLocalAddr(clientAddr(req));
  ctx.broadcast ??= () => {};

  ctx.publicConfig = (req) => ({
    thresholds: config.thresholds,
    safeZones: zones.list(),
    wifiPlaces: db.places(),
    anchor: { radiusM: config.anchor?.radiusM ?? 100, hours: config.anchor?.hours ?? 4 },
    /* a senha só aparece para quem abriu o painel no próprio computador */
    auth: {
      enabled: auth.enabled,
      remote: !ctx.isLocal(req) || auth.loggedIn(req),
      user: auth.enabled && ctx.isLocal(req) ? auth.user : undefined,
      password: auth.enabled && ctx.isLocal(req) && !auth.fromConfig ? auth.password : undefined,
      role: req.identity?.role ?? null,
    },
    offlineAfterMs: config.offlineAfterMs,
    /* a chave da CARTO vai para o navegador de qualquer forma (fica na URL dos blocos do mapa) */
    map: { cartoKey: config.map?.cartoKey || null },
    server: {
      host: os.hostname(),
      ips: localIps(),
      mqttPort: config.mqtt.embeddedBroker ? config.mqtt.port : null,
      mqttAuth: Boolean(config.mqtt.username),
      discovery: Boolean(config.discovery?.enabled),
      serial: usb.state.path,
    },
    /* senha do Wi-Fi de configuração da placa: só para quem pode configurar */
    portalPassword: req.identity?.role === 'admin' ? (config.portal?.password ?? 'echomap123') : undefined,
  });

  const app = express();
  app.disable('x-powered-by');
  /* cabeçalhos de segurança em todas as respostas, também no notebook (na nuvem o Caddy repete alguns):
     o navegador não adivinha o tipo dos arquivos, o painel não abre dentro de outro site (clickjacking
     na tela de login) e o endereço do painel não vai para outros sites (blocos do mapa, links) */
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(express.json({ limit: '32kb' }));

  /* Quem pode o quê (o mesmo filtro vale para todas as rotas, inclusive as futuras):
     - sem login: só a tela de login e /api/health; com o modo demonstração ligado, também as telas
       e as leituras de monitoramento (PUBLIC_GET), nunca escrita nem configurações;
     - viewer (acompanhante/avaliador): leituras, menos as de administração; escreve só na própria conta;
     - admin (e o próprio computador, com DASHBOARD_TRUST_LOCALHOST=1): tudo;
     - com troca de senha pendente: só a própria conta, até definir a senha nova. */
  const OPEN_PATHS = new Set(['/login.html', '/tokens.css', '/api/login', '/api/logout', '/api/login-info', '/api/health', '/favicon.ico']);
  const PUBLIC_GET = [/^\/api\/state$/, /^\/api\/devices\/[^/]+\/(readings|calibrations)$/, /^\/api\/events$/, /^\/api\/zones$/,
    /^\/api\/heatmap$/, /^\/api\/hotspots(\/export)?$/, /^\/api\/auth\/me$/];
  const ADMIN_GET = [/^\/api\/users(\/|$)/, /^\/api\/auth\/settings$/, /^\/api\/host-wifi/];
  const SELF_WRITE = [['PATCH', /^\/api\/auth\/me$/], ['POST', /^\/api\/auth\/change-password$/],
    ['DELETE', /^\/api\/auth\/sessions\/\d+$/], ['POST', /^\/api\/auth\/logout-all$/]];
  const SELF_READ = [/^\/api\/auth\/(me|sessions)$/];
  const any = (list, p) => list.some((re) => re.test(p));
  const isSelfWrite = (req) => SELF_WRITE.some(([m, re]) => m === req.method && re.test(req.path));

  app.use((req, res, next) => {
    const open = OPEN_PATHS.has(req.path) || req.path.startsWith('/vendor/fonts/');
    req.identity = auth.identify(req);
    const id = req.identity;
    if (open) return next();
    const api = req.path.startsWith('/api/');
    if (!id) {
      if (api) return res.status(401).json({ error: 'Entre com usuário e senha do painel.', login: true });
      return res.redirect(302, `/login.html?next=${encodeURIComponent(req.originalUrl)}`);
    }
    if (!api) return next();
    if (id.kind === 'public') {
      if (req.method === 'GET' && any(PUBLIC_GET, req.path)) return next();
      return res.status(401).json({ error: 'Modo demonstração: entre com um usuário para fazer isso.', login: true });
    }
    if (id.kind === 'user' && Number(id.user.must_change_password)) {
      if ((req.method === 'GET' && any(SELF_READ, req.path)) || isSelfWrite(req)) return next();
      return res.status(403).json({ error: 'Defina uma senha nova antes de usar o painel.', mustChangePassword: true });
    }
    if (id.role === 'admin') return next();
    /* viewer */
    if (req.method === 'GET' ? !any(ADMIN_GET, req.path) : isSelfWrite(req)) return next();
    return res.status(403).json({ error: 'Seu usuário é só de visualização: peça a um administrador.', forbidden: true });
  });
  registerAuthRoutes(app, ctx);
  /* saúde do serviço (sem login, sem dados pessoais): healthcheck do Docker, checklist da Mostra e curl -4/-6 */
  app.get('/api/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(ctx.health ? ctx.health() : { status: 'ok' });
  });

  app.use(express.static(path.join(ROOT, 'public')));
  app.use('/vendor/leaflet', express.static(path.join(ROOT, 'node_modules', 'leaflet', 'dist')));
  app.use('/vendor/qrcode', express.static(path.join(ROOT, 'node_modules', 'qrcode-generator', 'dist')));
  /* fontes servidas localmente (o painel funciona sem internet) */
  app.use('/vendor/fonts/sans', express.static(path.join(ROOT, 'node_modules', '@fontsource', 'plus-jakarta-sans', 'files'), { maxAge: '30d' }));
  app.use('/vendor/fonts/mono', express.static(path.join(ROOT, 'node_modules', '@fontsource', 'jetbrains-mono', 'files'), { maxAge: '30d' }));

  registerDeviceRoutes(app, ctx);
  registerConnectionRoutes(app, ctx);
  registerPlaceRoutes(app, ctx);
  if (ctx.hotspots) registerHotspotRoutes(app, ctx);
  if (ctx.email) registerEmailRoutes(app, ctx);
  registerUserRoutes(app, ctx);
  for (const register of ctx.extraRoutes ?? []) register(app, ctx);
  return app;
}
