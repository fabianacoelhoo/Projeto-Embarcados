/* Cópia das áreas críticas (GeoJSON) num bucket S3 — opcional, quase grátis (< US$ 0,10/mês).

   Sem chaves fixas: na EC2 do Learner Lab as credenciais temporárias vêm do perfil da instância
   (LabInstanceProfile -> LabRole) pelo serviço de metadados (IMDSv2). Fora da AWS, valem
   AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY/AWS_SESSION_TOKEN do ambiente, se existirem (nunca no Git).
   Sem S3_BACKUP_BUCKET, nada é feito e o painel mostra "não configurado".

   Assinatura AWS SigV4 feita aqui mesmo (node:crypto + fetch), sem o SDK da AWS. */
import crypto from 'node:crypto';

const IMDS = 'http://169.254.169.254';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest();
const encodeKey = (k) => k.split('/').map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

export function s3ConfigFromEnv(env = process.env) {
  return {
    bucket: String(env.S3_BACKUP_BUCKET ?? '').trim(),
    prefix: String(env.S3_BACKUP_PREFIX ?? 'echomap/hotspots/').replace(/^\/+/, ''),
    region: String(env.S3_BACKUP_REGION ?? env.AWS_REGION ?? '').trim(),
    everyMs: Number(env.S3_BACKUP_EVERY_H) > 0 ? Number(env.S3_BACKUP_EVERY_H) * 3600000 : 0,
  };
}

/* assinatura SigV4 de uma requisição (testada com o exemplo da documentação do S3) */
export function signV4({ method, host, path, query = '', headers, payloadHash, region, service = 's3', creds, amzDate }) {
  const date = amzDate.slice(0, 8);
  const all = { ...headers, host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  if (creds.sessionToken) all['x-amz-security-token'] = creds.sessionToken;
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonical = [method, path, query, names.map((k) => `${k}:${lower[k]}\n`).join(''), names.join(';'), payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${creds.secretAccessKey}`, date), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(toSign).digest('hex');
  return {
    signature,
    headers: { ...all, Authorization: `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` },
  };
}

/* credenciais: ambiente, ou perfil da instância EC2 (renovadas sozinhas antes de vencer) */
export function createCredentialProvider({ env = process.env, fetchFn = fetch } = {}) {
  let cached = null;
  async function imds(path, token) {
    const r = await fetchFn(`${IMDS}${path}`, { headers: { 'X-aws-ec2-metadata-token': token }, signal: AbortSignal.timeout(2000) });
    if (!r.ok) throw new Error(`metadados da EC2: HTTP ${r.status} em ${path}`);
    return r.text();
  }
  async function token() {
    const r = await fetchFn(`${IMDS}/latest/api/token`, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '300' }, signal: AbortSignal.timeout(2000) });
    if (!r.ok) throw new Error(`metadados da EC2: HTTP ${r.status}`);
    return r.text();
  }
  return {
    async get() {
      if (env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
        return { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || null, source: 'ambiente' };
      }
      if (cached && cached.expiresAt - Date.now() > 5 * 60000) return cached;
      let t;
      try { t = await token(); } catch { throw new Error('sem credenciais: fora de uma EC2 com perfil de instância (LabInstanceProfile)'); }
      const role = (await imds('/latest/meta-data/iam/security-credentials/', t)).split('\n')[0].trim();
      if (!role) throw new Error('a EC2 não tem perfil de instância: anexe o LabInstanceProfile');
      const c = JSON.parse(await imds(`/latest/meta-data/iam/security-credentials/${role}`, t));
      cached = { accessKeyId: c.AccessKeyId, secretAccessKey: c.SecretAccessKey, sessionToken: c.Token, expiresAt: Date.parse(c.Expiration), source: `perfil ${role}` };
      return cached;
    },
    async region() {
      if (env.AWS_REGION) return env.AWS_REGION;
      const t = await token();
      return (await imds('/latest/meta-data/placement/region', t)).trim();
    },
  };
}

export function createS3Backup({ config, buildBody, credentials = createCredentialProvider(), fetchFn = fetch, now = () => Date.now(), log = console }) {
  const cfg = config;
  const state = { configured: Boolean(cfg.bucket), bucket: cfg.bucket || null, last: null, lastError: null, count: 0 };
  let timer = null;

  async function backup(reason = 'manual') {
    if (!cfg.bucket) return { ok: false, configured: false, error: 'S3 não configurado (defina S3_BACKUP_BUCKET no .env da EC2).' };
    try {
      const creds = await credentials.get();
      const region = cfg.region || (await credentials.region());
      const body = Buffer.from(JSON.stringify(buildBody()));
      const stamp = new Date(now()).toISOString().replace(/[:]/g, '-').replace(/\.\d{3}Z$/, 'Z');
      const key = `${cfg.prefix}${cfg.prefix && !cfg.prefix.endsWith('/') ? '/' : ''}echomap-barreiras-${stamp}.geojson`;
      const host = `${cfg.bucket}.s3.${region}.amazonaws.com`;
      const path = `/${encodeKey(key)}`;
      const amzDate = new Date(now()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      const { headers } = signV4({
        method: 'PUT', host, path, region, creds, amzDate, payloadHash: crypto.createHash('sha256').update(body).digest('hex'),
        headers: { 'content-type': 'application/geo+json', 'content-length': String(body.length) },
      });
      delete headers.host;
      const r = await fetchFn(`https://${host}${path}`, { method: 'PUT', headers, body, signal: AbortSignal.timeout(15000) });
      if (!r.ok) {
        const text = (await r.text().catch(() => '')).replace(/\s+/g, ' ');
        const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
        throw new Error(`S3 respondeu HTTP ${r.status}${code ? ` (${code})` : ''}`);
      }
      state.last = { ts: now(), key, bytes: body.length, reason, url: `s3://${cfg.bucket}/${key}` };
      state.lastError = null;
      state.count += 1;
      log.log?.(`[S3] Cópia das áreas críticas salva em s3://${cfg.bucket}/${key} (${body.length} bytes)`);
      return { ok: true, ...state.last };
    } catch (err) {
      state.lastError = err.message;
      log.warn?.(`[S3] Cópia não foi feita: ${err.message}`);
      return { ok: false, configured: true, error: err.message };
    }
  }

  function start() {
    if (!cfg.bucket || !cfg.everyMs) return;
    timer = setInterval(() => backup('automático'), cfg.everyMs);
    timer.unref?.();
  }
  const stop = () => timer && clearInterval(timer);
  const status = () => ({ ...state, everyH: cfg.everyMs ? cfg.everyMs / 3600000 : 0 });
  return { backup, start, stop, status };
}
