/* Login, conta própria e configurações de acesso.
   POST /api/login, POST /api/logout, GET /api/login-info (abertas)
   GET/PATCH /api/auth/me, POST /api/auth/change-password, GET /api/auth/sessions,
   DELETE /api/auth/sessions/:id, POST /api/auth/logout-all (qualquer usuário logado)
   GET/PATCH /api/auth/settings (só admin) */
import { AuthError, publicUser } from '../auth.js';

/* executa e transforma AuthError em resposta HTTP (400/403/404/409); o resto vira 500 */
export const handle = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (err) {
    if (err instanceof AuthError) return res.status(err.status).json({ error: err.message });
    console.error('[LOGIN]', err);
    res.status(500).json({ error: 'Erro interno.' });
  }
};

/* conta própria exige um usuário de verdade (o "próprio computador" não tem senha nem sessões) */
const needUser = (req) => {
  if (req.identity?.kind !== 'user') throw new AuthError(400, 'Entre com um usuário para mudar perfil, senha ou sessões. Neste computador o painel abre direto, sem conta.');
  return req.identity;
};

export function registerAuthRoutes(app, ctx) {
  const { auth } = ctx;

  app.post('/api/login', (req, res) => {
    const out = auth.login(req, req.body?.password, req.body?.user);
    if (!out.ok) {
      if (out.retryAfter) res.setHeader('Retry-After', String(out.retryAfter));
      return res.status(out.status).json({ error: out.error, retryAfter: out.retryAfter });
    }
    res.setHeader('Set-Cookie', out.cookie);
    res.json({ ok: true, user: out.user });
  });
  app.post('/api/logout', (req, res) => { res.setHeader('Set-Cookie', auth.logout(req)); res.json({ ok: true }); });
  /* a tela de login sempre pede usuário; userRequired fica para versões antigas da página */
  app.get('/api/login-info', (req, res) => res.json({ userRequired: true, demo: Boolean(auth.settings().allow_public_readonly) }));

  app.get('/api/auth/me', handle((req) => {
    const id = req.identity;
    if (id?.kind === 'user') return { ...publicUser(id.user), kind: 'user' };
    if (id?.kind === 'local') return { kind: 'local', role: 'admin', display_name: 'Este computador', username: null };
    return { kind: 'public', role: 'public', display_name: 'Visitante (modo demonstração)', username: null };
  }));
  app.patch('/api/auth/me', handle((req) => auth.updateMe(needUser(req).user.id, req.body ?? {})));
  app.post('/api/auth/change-password', handle((req) => {
    const id = needUser(req);
    return { ok: true, user: auth.changePassword(id.user.id, id.sessionId, req.body ?? {}) };
  }));
  app.get('/api/auth/sessions', handle((req) => {
    const id = needUser(req);
    return { sessions: auth.sessions(id.user.id, id.sessionId) };
  }));
  app.delete('/api/auth/sessions/:id', handle((req) => {
    const id = needUser(req);
    if (Number(req.params.id) === id.sessionId) throw new AuthError(400, 'Para encerrar esta sessão, use Sair.');
    return auth.revokeSession(id.user.id, req.params.id);
  }));
  app.post('/api/auth/logout-all', handle((req) => {
    const id = needUser(req);
    return auth.revokeOthers(id.user.id, id.sessionId);
  }));

  app.get('/api/auth/settings', handle(() => auth.settings()));
  app.patch('/api/auth/settings', handle((req) => auth.updateSettings(req.body ?? {})));
}
