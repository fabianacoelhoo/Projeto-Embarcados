import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { migrateAuth, openDb } from './db.js';

/* Login do painel: usuários com papel (admin / viewer), sessões guardadas no SQLite e configurações de acesso.

   - Quem abre no PRÓPRIO computador (localhost) entra direto como administrador, a não ser que
     DASHBOARD_TRUST_LOCALHOST=0. Atrás do Caddy (TRUST_PROXY=1) ninguém é "localhost".
   - Primeiro usuário (tabela users vazia): admin criado com DASHBOARD_USER/DASHBOARD_PASS do .env
     (ou auth.user/auth.password do config.json). Sem senha configurada, vale a senha que o painel já
     tinha gerado em data/auth.json (fora do Git) ou uma nova, mostrada só no terminal e no painel
     aberto no próprio computador; ela pede troca no primeiro acesso.
   - Esquecer a senha do admin: DASHBOARD_RESET_ADMIN=1 no .env aplica de novo o DASHBOARD_PASS ao
     usuário DASHBOARD_USER (ou "admin") na próxima inicialização.
   - Senha: crypto.scryptSync com sal aleatório por usuário e comparação em tempo constante
     (sem bcrypt: nada nativo para compilar no Docker Alpine). Hash e sal nunca saem desta camada.
   - Sessão: token aleatório de 32 bytes no cookie HttpOnly; no banco fica só o SHA-256 dele, com
     validade (session_ttl_hours), aparelho, IP e último acesso. Trocar/redefinir a senha ou desativar
     o usuário encerra as sessões na hora. */

const LOCAL = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
export const isLocalAddr = (addr) => LOCAL.has(addr);

/* Atrás de um proxy reverso (Caddy na nuvem, TRUST_PROXY=1), toda conexão chega de 127.0.0.1: o
   endereço real é o primeiro do X-Forwarded-For (o Caddy descarta o que o cliente mandou). Sem isso,
   qualquer visitante pareceria "o próprio computador" e entraria sem senha. */
export function clientAddr(req) {
  const sock = req.socket?.remoteAddress ?? '';
  if (process.env.TRUST_PROXY === '1' && isLocalAddr(sock)) {
    const fwd = String(req.headers?.['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return sock;
}

export const COOKIE = 'echomap_sess';
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; /* sem 0/o, 1/l/i: fácil de digitar no celular */
const GENERATED_RE = /^[a-z2-9]{4}-[a-z2-9]{4}$/i;

export function generatePassword() {
  let s = '';
  for (let i = 0; i < 8; i += 1) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/* ---------- senhas: scrypt nativo ---------- */
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
export function hashPassword(pass) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pass), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(pass, stored) {
  const [alg, N, r, p, saltB64, hashB64] = String(stored ?? '').split('$');
  if (alg !== 'scrypt' || !saltB64 || !hashB64) return false;
  const want = Buffer.from(hashB64, 'base64');
  const got = crypto.scryptSync(String(pass ?? ''), Buffer.from(saltB64, 'base64'), want.length, { N: Number(N), r: Number(r), p: Number(p) });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
/* para "usuário não existe" gastar o mesmo tempo de "senha errada" */
const DUMMY_HASH = hashPassword('echomap-dummy-password');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/* ---------- validação ---------- */
export const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;
export const ROLES = ['admin', 'viewer'];
export const SESSION_TTL_OPTIONS = [1, 8, 24, 168];
export const DEFAULT_SETTINGS = { session_ttl_hours: 24, allow_public_readonly: false, max_login_attempts: 5, lockout_minutes: 5 };
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export const normUsername = (u) => String(u ?? '').trim().toLowerCase();

export class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new AuthError(status, message); };

function checkPassword(p) {
  const s = String(p ?? '');
  if (s.length < 8) fail(400, 'A senha precisa de pelo menos 8 caracteres.');
  if (s.length > 128) fail(400, 'A senha pode ter no máximo 128 caracteres.');
  if (!s.trim()) fail(400, 'A senha não pode ser só espaços.');
  return s;
}
function checkDisplayName(n, fallback) {
  const s = String(n ?? fallback ?? '').trim().replace(/\s+/g, ' ');
  if (!s) fail(400, 'Informe o nome de exibição.');
  if (s.length > 60) fail(400, 'O nome de exibição pode ter no máximo 60 caracteres.');
  return s;
}
function checkEmail(e) {
  const s = String(e ?? '').trim();
  if (!s) return null;
  if (s.length > 120 || !EMAIL_RE.test(s)) fail(400, 'E-mail inválido.');
  return s;
}
function checkRole(r) {
  if (!ROLES.includes(r)) fail(400, 'Papel inválido: use admin ou viewer.');
  return r;
}

/* o que pode sair na API: nunca o hash nem o sal */
export const publicUser = (u) => u && ({
  id: Number(u.id),
  username: u.username,
  display_name: u.display_name,
  email: u.email ?? null,
  role: u.role,
  is_active: Boolean(Number(u.is_active)),
  must_change_password: Boolean(Number(u.must_change_password)),
  created_at: u.created_at == null ? null : Number(u.created_at),
  updated_at: u.updated_at == null ? null : Number(u.updated_at),
  last_login_at: u.last_login_at == null ? null : Number(u.last_login_at),
});

/* nome curto do navegador para a lista de sessões ("Chrome no Android") */
export function describeAgent(ua) {
  const s = String(ua ?? '');
  if (!s) return 'Aparelho desconhecido';
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Firefox\//.test(s) ? 'Firefox'
    : /Chrome\//.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : /curl\//i.test(s) ? 'curl' : 'Navegador';
  const osName = /Android/.test(s) ? 'Android' : /iPhone|iPad/.test(s) ? 'iOS' : /Windows/.test(s) ? 'Windows'
    : /Mac OS X/.test(s) ? 'macOS' : /Linux/.test(s) ? 'Linux' : '';
  return osName ? `${browser} no ${osName}` : browser;
}

export function createAuth({
  db = null, dataDir, password = null, user = null, enabled = true, trustLocalhost = true, secure = false,
  resetAdmin = false, log = console, now = () => Date.now(),
} = {}) {
  const store = db ?? openDb(':memory:');
  const raw = store.raw;
  migrateAuth(raw);
  const q = {
    count: raw.prepare('SELECT COUNT(*) AS n FROM users'),
    byName: raw.prepare('SELECT * FROM users WHERE username = ?'),
    byId: raw.prepare('SELECT * FROM users WHERE id = ?'),
    all: raw.prepare('SELECT * FROM users ORDER BY role, username'),
    activeAdmins: raw.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1"),
    insert: raw.prepare(`INSERT INTO users(username, display_name, email, role, password_hash, is_active, must_change_password, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`),
    update: raw.prepare('UPDATE users SET display_name = ?, email = ?, role = ?, is_active = ?, updated_at = ? WHERE id = ?'),
    setPass: raw.prepare('UPDATE users SET password_hash = ?, must_change_password = ?, updated_at = ? WHERE id = ?'),
    setLogin: raw.prepare('UPDATE users SET last_login_at = ? WHERE id = ?'),
    remove: raw.prepare('DELETE FROM users WHERE id = ?'),
    sInsert: raw.prepare(`INSERT INTO user_sessions(user_id, token_hash, user_agent, ip_address, created_at, last_seen_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
    sByToken: raw.prepare(`SELECT s.id AS session_id, s.last_seen_at, s.expires_at, u.* FROM user_sessions s
      JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1`),
    sTouch: raw.prepare('UPDATE user_sessions SET last_seen_at = ?, ip_address = ? WHERE id = ?'),
    sOfUser: raw.prepare('SELECT * FROM user_sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC'),
    sDelete: raw.prepare('DELETE FROM user_sessions WHERE id = ? AND user_id = ?'),
    sDeleteToken: raw.prepare('DELETE FROM user_sessions WHERE token_hash = ?'),
    sDeleteUser: raw.prepare('DELETE FROM user_sessions WHERE user_id = ?'),
    sDeleteOthers: raw.prepare('DELETE FROM user_sessions WHERE user_id = ? AND id != ?'),
    sPurge: raw.prepare('DELETE FROM user_sessions WHERE expires_at <= ?'),
    getSetting: raw.prepare('SELECT key, value FROM auth_settings'),
    putSetting: raw.prepare('INSERT INTO auth_settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  };
  const tx = (fn) => {
    raw.exec('BEGIN IMMEDIATE');
    try { const r = fn(); raw.exec('COMMIT'); return r; } catch (err) { raw.exec('ROLLBACK'); throw err; }
  };

  /* ---------- configurações ---------- */
  function settings() {
    const out = { ...DEFAULT_SETTINGS };
    for (const { key, value } of q.getSetting.all()) {
      if (!(key in out)) continue;
      out[key] = typeof DEFAULT_SETTINGS[key] === 'boolean' ? value === '1' : Number(value);
    }
    return out;
  }
  function updateSettings(patch = {}) {
    const cur = settings();
    const next = { ...cur };
    if (patch.session_ttl_hours !== undefined) {
      const h = Number(patch.session_ttl_hours);
      if (!SESSION_TTL_OPTIONS.includes(h)) fail(400, `Duração da sessão: ${SESSION_TTL_OPTIONS.join(', ')} horas.`);
      next.session_ttl_hours = h;
    }
    if (patch.allow_public_readonly !== undefined) next.allow_public_readonly = Boolean(patch.allow_public_readonly);
    if (patch.max_login_attempts !== undefined) {
      const n = Number(patch.max_login_attempts);
      if (!Number.isInteger(n) || n < 3 || n > 20) fail(400, 'Tentativas antes do bloqueio: de 3 a 20.');
      next.max_login_attempts = n;
    }
    if (patch.lockout_minutes !== undefined) {
      const n = Number(patch.lockout_minutes);
      if (!Number.isInteger(n) || n < 1 || n > 60) fail(400, 'Tempo de bloqueio: de 1 a 60 minutos.');
      next.lockout_minutes = n;
    }
    for (const [k, v] of Object.entries(next)) q.putSetting.run(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
    return next;
  }

  /* ---------- primeiro admin (zero lockout) ---------- */
  const file = dataDir ? path.join(dataDir, 'auth.json') : null;
  const seedName = normUsername(user || 'admin');
  let generated = null; /* senha gerada que ainda vale (mostrada só no próprio computador) */
  let seedSource = password ? 'env' : 'generated';
  function seed() {
    if (Number(q.count.get().n) > 0) return false;
    if (!USERNAME_RE.test(seedName)) fail(500, `DASHBOARD_USER inválido ("${seedName}"): use 3 a 32 letras minúsculas, números, ponto, _ ou -.`);
    let pass = password ? String(password) : null;
    if (!pass && file) {
      /* instalações antigas: a senha que os celulares já usam continua valendo */
      try { pass = JSON.parse(fs.readFileSync(file, 'utf8')).password ?? null; } catch { /* sem arquivo */ }
      if (pass) seedSource = 'legacy';
    }
    if (!pass) {
      pass = generatePassword();
      if (file) {
        let saved = {};
        try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* primeira vez */ }
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, `${JSON.stringify({ ...saved, password: pass }, null, 2)}\n`, { mode: 0o600 });
      }
    }
    const t = now();
    q.insert.run(seedName, seedName === 'admin' ? 'Administrador' : seedName, null, 'admin', hashPassword(pass), password ? 0 : 1, t, t);
    if (!password) generated = pass;
    log.log?.(`[LOGIN] Primeiro administrador criado: "${seedName}"${password ? ' com a senha do DASHBOARD_PASS' : ' (troca de senha pedida no primeiro acesso)'}.`);
    return true;
  }
  seed();
  /* senha gerada de uma instalação anterior ainda em uso pelo admin? (para mostrar no próprio PC) */
  if (!generated && !password && file) {
    try {
      const old = JSON.parse(fs.readFileSync(file, 'utf8')).password;
      const u = q.byName.get(seedName);
      if (old && u && verifyPassword(old, u.password_hash)) generated = old;
    } catch { /* sem arquivo */ }
  }
  if (resetAdmin && password) {
    const t = now();
    const u = q.byName.get(seedName);
    if (u) {
      tx(() => {
        q.setPass.run(hashPassword(password), 0, t, u.id);
        q.update.run(u.display_name, u.email, 'admin', 1, t, u.id);
        q.sDeleteUser.run(u.id);
      });
    } else {
      q.insert.run(seedName, seedName, null, 'admin', hashPassword(password), 0, t, t);
    }
    generated = null;
    log.warn?.(`[LOGIN] DASHBOARD_RESET_ADMIN=1: senha do administrador "${seedName}" redefinida pelo .env. Tire essa linha do .env.`);
  }

  /* ---------- sessões ---------- */
  const cookieFlags = `HttpOnly; SameSite=Lax; Path=/${secure ? '; Secure' : ''}`;
  const tokenOf = (req) => (req.headers?.cookie ?? '').split(';').map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  let lastPurge = 0;

  function sessionOf(req) {
    const tok = tokenOf(req);
    if (!tok || tok.length < 20) return null;
    const t = now();
    if (t - lastPurge > 3600000) { lastPurge = t; q.sPurge.run(t); }
    const row = q.sByToken.get(sha256(tok), t);
    if (!row) return null;
    if (t - Number(row.last_seen_at) > 60000) q.sTouch.run(t, clientAddr(req), row.session_id);
    return { sessionId: Number(row.session_id), user: row };
  }
  function newSession(userRow, req) {
    const tok = crypto.randomBytes(32).toString('base64url');
    const t = now();
    const ttlS = settings().session_ttl_hours * 3600;
    const r = q.sInsert.run(userRow.id, sha256(tok), String(req.headers?.['user-agent'] ?? '').slice(0, 300), clientAddr(req), t, t, t + ttlS * 1000);
    return { cookie: `${COOKIE}=${tok}; ${cookieFlags}; Max-Age=${ttlS}`, sessionId: Number(r.lastInsertRowid) };
  }

  /* quem está pedindo: usuário logado, o próprio computador (admin) ou visitante do modo demonstração */
  function identify(req) {
    if (!enabled) return { kind: 'local', role: 'admin' };
    const s = sessionOf(req);
    if (s) return { kind: 'user', role: s.user.role, user: s.user, sessionId: s.sessionId };
    if (trustLocalhost && isLocalAddr(clientAddr(req))) return { kind: 'local', role: 'admin' };
    if (settings().allow_public_readonly) return { kind: 'public', role: 'public' };
    return null;
  }

  /* ---------- tentativas de login (por IP e por usuário) ---------- */
  const fails = new Map();
  const blockedFor = (key) => {
    const f = fails.get(key);
    return f && f.until > now() ? Math.ceil((f.until - now()) / 1000) : 0;
  };
  const registerFail = (key, st) => {
    const f = fails.get(key) ?? { count: 0, until: 0 };
    if (f.until && f.until <= now()) { f.count = 0; f.until = 0; }
    f.count += 1;
    if (f.count >= st.max_login_attempts) f.until = now() + st.lockout_minutes * 60000;
    fails.set(key, f);
  };

  function login(req, givenPass, givenUser) {
    const st = settings();
    const ip = clientAddr(req);
    const name = normUsername(givenUser || (Number(q.count.get().n) === 1 ? q.all.all()[0]?.username : ''));
    const keys = [`ip:${ip}`, ...(name ? [`user:${name}`] : [])];
    const wait = Math.max(...keys.map(blockedFor));
    if (wait) return { status: 429, error: `Muitas tentativas. Espere ${wait >= 90 ? `${Math.ceil(wait / 60)} min` : `${wait} s`} e tente de novo.`, retryAfter: wait };
    const u = name ? q.byName.get(name) : null;
    let ok = verifyPassword(givenPass, u?.password_hash ?? DUMMY_HASH);
    /* senha gerada (abcd-efgh): o teclado do celular costuma pôr a primeira letra em maiúscula */
    if (!ok && u && GENERATED_RE.test(String(givenPass ?? '').trim())) ok = verifyPassword(String(givenPass).trim().toLowerCase(), u.password_hash);
    if (!u || !ok || !Number(u.is_active)) {
      for (const k of keys) registerFail(k, st);
      return { status: 401, error: 'Usuário ou senha errados.' };
    }
    for (const k of keys) fails.delete(k);
    q.setLogin.run(now(), u.id);
    const s = newSession(u, req);
    return { ok: true, cookie: s.cookie, user: publicUser(q.byId.get(u.id)) };
  }
  function logout(req) {
    const tok = tokenOf(req);
    if (tok) q.sDeleteToken.run(sha256(tok));
    return `${COOKIE}=; ${cookieFlags}; Max-Age=0`;
  }

  /* ---------- usuários ---------- */
  const getUser = (id) => q.byId.get(Number(id)) ?? fail(404, 'Usuário não encontrado.');
  const isLastActiveAdmin = (u) => u.role === 'admin' && Number(u.is_active) === 1 && Number(q.activeAdmins.get().n) <= 1;

  function createUser(body = {}) {
    const username = normUsername(body.username);
    if (!USERNAME_RE.test(username)) fail(400, 'Usuário: 3 a 32 caracteres, só letras minúsculas, números, ponto, _ ou -.');
    if (q.byName.get(username)) fail(409, `O usuário "${username}" já existe.`);
    const pass = checkPassword(body.password);
    const display = checkDisplayName(body.display_name, username);
    const email = checkEmail(body.email);
    const role = checkRole(body.role ?? 'viewer');
    const t = now();
    const r = q.insert.run(username, display, email, role, hashPassword(pass), body.must_change_password === false ? 0 : 1, t, t);
    return publicUser(q.byId.get(Number(r.lastInsertRowid)));
  }
  function updateUser(actor, id, body = {}) {
    const u = getUser(id);
    const role = body.role === undefined ? u.role : checkRole(body.role);
    const active = body.is_active === undefined ? Number(u.is_active) : (body.is_active ? 1 : 0);
    const self = actor?.user && Number(actor.user.id) === Number(u.id);
    if (self && !active) fail(400, 'Você não pode desativar a própria conta.');
    if (isLastActiveAdmin(u) && (role !== 'admin' || !active)) fail(400, 'Este é o último administrador ativo: crie ou ative outro admin antes.');
    const display = body.display_name === undefined ? u.display_name : checkDisplayName(body.display_name);
    const email = body.email === undefined ? u.email : checkEmail(body.email);
    tx(() => {
      q.update.run(display, email, role, active, now(), u.id);
      if (!active) q.sDeleteUser.run(u.id); /* desativado: sai de todos os aparelhos na hora */
    });
    return publicUser(q.byId.get(u.id));
  }
  function resetPassword(actor, id, body = {}) {
    const u = getUser(id);
    const pass = checkPassword(body.password);
    tx(() => {
      q.setPass.run(hashPassword(pass), body.must_change_password === false ? 0 : 1, now(), u.id);
      q.sDeleteUser.run(u.id);
    });
    if (u.username === seedName) generated = null;
    return publicUser(q.byId.get(u.id));
  }
  function deleteUser(actor, id) {
    const u = getUser(id);
    if (actor?.user && Number(actor.user.id) === Number(u.id)) fail(400, 'Você não pode excluir a própria conta.');
    if (isLastActiveAdmin(u)) fail(400, 'Este é o último administrador ativo e não pode ser excluído.');
    q.remove.run(u.id); /* sessões saem junto (ON DELETE CASCADE) */
    q.sDeleteUser.run(u.id);
    return { ok: true };
  }
  function updateMe(userId, body = {}) {
    const u = getUser(userId);
    const display = body.display_name === undefined ? u.display_name : checkDisplayName(body.display_name);
    const email = body.email === undefined ? u.email : checkEmail(body.email);
    q.update.run(display, email, u.role, Number(u.is_active), now(), u.id);
    return publicUser(q.byId.get(u.id));
  }
  function changePassword(userId, sessionId, body = {}) {
    const u = getUser(userId);
    if (!verifyPassword(body.currentPassword, u.password_hash)) fail(400, 'A senha atual está errada.');
    const pass = checkPassword(body.newPassword);
    if (pass === String(body.currentPassword)) fail(400, 'A nova senha precisa ser diferente da atual.');
    tx(() => {
      q.setPass.run(hashPassword(pass), 0, now(), u.id);
      q.sDeleteOthers.run(u.id, sessionId ?? -1); /* os outros aparelhos saem; este continua */
    });
    if (u.username === seedName) generated = null;
    return publicUser(q.byId.get(u.id));
  }
  function sessions(userId, currentId) {
    return q.sOfUser.all(Number(userId), now()).map((s) => ({
      id: Number(s.id),
      device: describeAgent(s.user_agent),
      ip_address: s.ip_address,
      created_at: Number(s.created_at),
      last_seen_at: Number(s.last_seen_at),
      expires_at: Number(s.expires_at),
      current: Number(s.id) === Number(currentId),
    }));
  }
  function revokeSession(userId, sessionId) {
    const r = q.sDelete.run(Number(sessionId), Number(userId));
    if (!Number(r.changes)) fail(404, 'Sessão não encontrada.');
    return { ok: true };
  }
  const revokeOthers = (userId, currentId) => ({ ok: true, closed: Number(q.sDeleteOthers.run(Number(userId), currentId ?? -1).changes) });

  return {
    enabled,
    trustLocalhost,
    /* compatibilidade com o painel e o terminal */
    get user() { return seedName; },
    get password() { return generated ?? undefined; },
    get fromConfig() { return seedSource === 'env'; },
    source: password ? '(definida em DASHBOARD_PASS no .env ou em "auth.password" no config.json)'
      : '(gerada pelo painel; troque em Conta e acesso, ou defina DASHBOARD_PASS no .env antes do primeiro uso)',
    isLocal: (req) => isLocalAddr(clientAddr(req)),
    identify,
    allowed: (req) => identify(req) != null,
    loggedIn: (req) => identify(req)?.kind === 'user',
    login,
    logout,
    logoutCookie: () => `${COOKIE}=; ${cookieFlags}; Max-Age=0`,
    settings,
    updateSettings,
    listUsers: () => q.all.all().map(publicUser),
    getUser: (id) => publicUser(getUser(id)),
    createUser,
    updateUser,
    resetPassword,
    deleteUser,
    updateMe,
    changePassword,
    sessions,
    revokeSession,
    revokeOthers,
    userCount: () => Number(q.count.get().n),
  };
}
