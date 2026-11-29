/* EchoMap · Conta e acesso: menu do usuário, troca obrigatória de senha, perfil, sessões,
   gerenciamento de usuários (admin) e configurações de acesso do painel (admin).
   Recebe do app.js os utilitários de tela (sem framework, sem build). */

const SVG = {
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6.5 6.5 0 0 1 3.5 6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 9.2-9.2M17 6l3 3M14.5 8.5l2 2"/>',
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5M5 12h11"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a10 10 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  device: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2"/><path d="M11 18.5h2"/>',
  shield: '<path d="M12 3 4 6v6c0 5 3.4 8.4 8 9 4.6-.6 8-4 8-9V6l-8-3Z"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
};
const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${SVG[name] ?? ''}</svg>`;
const ROLE_LABEL = { admin: 'Admin', viewer: 'Visualizador', public: 'Demonstração' };
const TTL_LABEL = { 1: '1 h', 8: '8 h', 24: '24 h', 168: '7 dias' };

export function createAccount({ $, esc, setHTML, toast, fmtAgo }) {
  const acc = { me: null, users: [], settings: null, sessions: [], editing: null };

  /* ---------- API ---------- */
  async function api(method, url, body) {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const err = new Error(data.error || `Erro ${res.status}`); err.status = res.status; throw err; }
    return data;
  }

  const isAdmin = () => acc.me?.role === 'admin';
  const isUser = () => acc.me?.kind === 'user';
  const canWrite = isAdmin;

  /* visualizador e visitante: esconde o que só o admin pode fazer (html.ro no style.css) */
  function applyRole() {
    const root = document.documentElement;
    root.classList.toggle('ro', !isAdmin());
    root.dataset.role = acc.me?.role ?? 'none';
  }

  async function loadMe() {
    try { acc.me = await api('GET', '/api/auth/me'); } catch { acc.me = null; }
    applyRole();
    renderUserMenu();
    if (acc.me?.must_change_password) openForcedPassword();
    return acc.me;
  }

  /* 403 de troca pendente vira o modal; 403 de visualizador vira aviso, em qualquer tela */
  function installFetchGuard() {
    const orig = window.fetch.bind(window);
    window.fetch = async (...args) => {
      const res = await orig(...args);
      const method = String(args[1]?.method ?? 'GET').toUpperCase();
      if (res.status === 403) {
        res.clone().json().then((b) => {
          if (b?.mustChangePassword) openForcedPassword();
          else if (b?.forbidden && method !== 'GET') toast(b.error); /* leituras automáticas não incomodam */
        }).catch(() => {});
      }
      return res;
    };
  }

  /* ---------- menu do usuário (cabeçalho) ---------- */
  function initialOf(me) {
    const n = (me?.display_name || me?.username || '?').trim();
    return (n[0] ?? '?').toUpperCase();
  }
  function renderUserMenu() {
    const host = $('#userMenu');
    if (!host || !acc.me) return;
    const me = acc.me;
    const name = me.display_name || me.username || '';
    const role = ROLE_LABEL[me.role] ?? me.role;
    const items = me.kind === 'public'
      ? `<a role="menuitem" href="/login.html">${icon('key')}Entrar com usuário</a>`
      : `<a role="menuitem" href="#/conta">${icon('user')}Conta e acesso</a>
         ${me.kind === 'user' ? `<button role="menuitem" type="button" data-logout>${icon('logout')}Sair</button>`
          : `<a role="menuitem" href="/login.html">${icon('key')}Entrar com outro usuário</a>`}`;
    setHTML(host, `<button class="user-btn" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="userPop" title="${esc(name)} (${esc(role)})">
        <span class="avatar-sm" aria-hidden="true">${esc(initialOf(me))}</span>
        <span class="um-name">${esc(name)}</span>
        <span class="role-tag ${esc(me.role)}">${esc(role)}</span>
        ${icon('chevron', 'um-chev')}
      </button>
      <div class="um-pop" id="userPop" role="menu" hidden>
        <div class="um-head"><strong>${esc(name)}</strong><span>${me.username ? `@${esc(me.username)}` : me.kind === 'local' ? 'aberto no próprio computador' : 'sem login'}</span></div>
        ${items}
      </div>`);
  }
  function closeMenu() {
    const pop = $('#userPop');
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    $('#userMenu .user-btn')?.setAttribute('aria-expanded', 'false');
  }
  async function logout() {
    await fetch('/api/logout', { method: 'POST' }).catch(() => {});
    location.href = '/login.html';
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('#userMenu .user-btn');
    if (btn) {
      const pop = $('#userPop');
      pop.hidden = !pop.hidden;
      btn.setAttribute('aria-expanded', String(!pop.hidden));
      if (!pop.hidden) pop.querySelector('a, button')?.focus();
      return;
    }
    if (e.target.closest('[data-logout]')) { e.preventDefault(); logout(); return; }
    if (!e.target.closest('#userPop')) closeMenu();
    else if (e.target.closest('a')) closeMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  /* ---------- modal genérico (<dialog>) ---------- */
  function modal({ title, body, submit = 'Salvar', danger = false, locked = false, onSubmit }) {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal';
    dlg.innerHTML = `<form method="dialog" class="modal-card" novalidate>
        <div class="modal-head"><h2>${esc(title)}</h2>${locked ? '' : `<button type="button" class="icon-btn" data-close aria-label="Fechar">${icon('close')}</button>`}</div>
        <div class="modal-body">${body}</div>
        <p class="form-err" role="alert"></p>
        <div class="modal-foot">${locked ? '' : '<button type="button" class="btn" data-close>Cancelar</button>'}
          <button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(submit)}</button></div>
      </form>`;
    document.body.append(dlg);
    const form = dlg.querySelector('form');
    const err = dlg.querySelector('.form-err');
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); if (!locked) close(); });
    dlg.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
    dlg.addEventListener('click', (e) => {
      const t = e.target.closest('[data-reveal]');
      if (!t) return;
      const input = dlg.querySelector(`#${t.dataset.reveal}`);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      t.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
      t.setAttribute('aria-pressed', String(show));
      t.innerHTML = icon(show ? 'eyeOff' : 'eye');
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      const btn = form.querySelector('[type="submit"]');
      btn.disabled = true;
      try {
        const ok = await onSubmit(form, dlg);
        if (ok !== false) close();
      } catch (ex) {
        err.textContent = ex.message;
      }
      btn.disabled = false;
    });
    dlg.showModal();
    dlg.querySelector('input:not([type="hidden"]), select')?.focus();
    return dlg;
  }
  const field = (id, label, input, hint = '') => `<div class="field"><label for="${id}">${label}</label>${input}${hint ? `<p class="hint" id="${id}-hint">${hint}</p>` : ''}</div>`;
  const passInput = (id, autocomplete, extra = '') => `<div class="pw-wrap"><input type="password" id="${id}" autocomplete="${autocomplete}" autocapitalize="none" spellcheck="false" minlength="8" maxlength="128" ${extra}>
      <button type="button" class="pw-eye" data-reveal="${id}" aria-label="Mostrar senha" aria-pressed="false">${icon('eye')}</button></div>`;
  const PW_HINT = 'Pelo menos 8 caracteres. Uma frase curta é mais fácil de lembrar e difícil de adivinhar.';
  const val = (form, id) => form.querySelector(`#${id}`)?.value ?? '';

  function checkNewPassword(next, confirm) {
    if (next.length < 8) throw new Error('A nova senha precisa de pelo menos 8 caracteres.');
    if (next !== confirm) throw new Error('A confirmação não é igual à nova senha.');
  }

  /* ---------- troca obrigatória (primeiro acesso ou senha redefinida) ---------- */
  let forcedOpen = false;
  function openForcedPassword() {
    if (forcedOpen || !isUser()) return;
    forcedOpen = true;
    modal({
      title: 'Defina uma senha nova',
      locked: true,
      submit: 'Salvar senha e continuar',
      body: `<p class="modal-lead">Sua senha foi criada ou redefinida por um administrador. Antes de usar o painel, escolha uma senha só sua.</p>
        ${field('fpCur', 'Senha atual', passInput('fpCur', 'current-password', 'required'))}
        ${field('fpNew', 'Nova senha', passInput('fpNew', 'new-password', 'required aria-describedby="fpNew-hint"'), PW_HINT)}
        ${field('fpConf', 'Confirme a nova senha', passInput('fpConf', 'new-password', 'required'))}
        <button type="button" class="link-btn" data-logout>Sair em vez disso</button>`,
      async onSubmit(form) {
        checkNewPassword(val(form, 'fpNew'), val(form, 'fpConf'));
        await api('POST', '/api/auth/change-password', { currentPassword: val(form, 'fpCur'), newPassword: val(form, 'fpNew') });
        location.reload();
        return false;
      },
    });
  }

  /* ================================================================ tela Conta e acesso */
  const view = {
    mount() {
      const me = acc.me ?? {};
      const intro = me.kind === 'local'
        ? 'Você está no próprio computador do servidor, que entra como administrador sem conta. Perfil, senha e sessões valem para quem entra com usuário.'
        : me.kind === 'public' ? 'Modo demonstração: você vê as telas sem login. Para mexer em algo, entre com um usuário.'
          : 'Seu perfil, sua senha e os aparelhos conectados à sua conta.';
      const mine = isUser() ? `
        <section class="panel" aria-labelledby="acProfileH">
          <div class="section-head"><h2 id="acProfileH">Meu perfil</h2><span class="aside">@${esc(me.username)}</span></div>
          <form class="ac-form" id="acProfile" novalidate>
            ${field('acName', 'Nome de exibição', `<input type="text" id="acName" maxlength="60" autocomplete="name" value="${esc(me.display_name)}" required>`)}
            ${field('acEmail', 'E-mail', `<input type="email" id="acEmail" maxlength="120" autocomplete="email" inputmode="email" value="${esc(me.email ?? '')}" placeholder="opcional">`)}
            <p class="form-err" role="alert"></p>
            <div class="actions"><button class="btn" type="submit">Salvar perfil</button></div>
          </form>
        </section>
        <section class="panel" aria-labelledby="acPwH">
          <div class="section-head"><h2 id="acPwH">Alterar senha</h2></div>
          <form class="ac-form" id="acPw" novalidate>
            ${field('acPwCur', 'Senha atual', passInput('acPwCur', 'current-password', 'required'))}
            ${field('acPwNew', 'Nova senha', passInput('acPwNew', 'new-password', 'required aria-describedby="acPwNew-hint"'), PW_HINT)}
            ${field('acPwConf', 'Confirme a nova senha', passInput('acPwConf', 'new-password', 'required'))}
            <ul class="pw-req" id="acPwReq" aria-live="polite"><li data-req="len">8 caracteres ou mais</li><li data-req="same">confirmação igual</li></ul>
            <p class="form-err" role="alert"></p>
            <div class="actions"><button class="btn" type="submit">${icon('lock')}Alterar senha</button></div>
            <p class="explain">Ao trocar a senha, os outros aparelhos conectados à sua conta saem; este continua.</p>
          </form>
        </section>
        <section class="panel" aria-labelledby="acSessH">
          <div class="section-head"><h2 id="acSessH">Sessões ativas</h2><span class="aside" id="acSessCount"></span></div>
          <ul class="sess-list" id="acSess"><li class="explain">Carregando…</li></ul>
          <div class="actions"><button class="btn" type="button" id="acSessOthers">Encerrar outras sessões</button></div>
        </section>` : `<section class="panel"><p class="explain" style="margin:0">${esc(intro)}</p>
          ${me.kind === 'public' ? '<div class="actions"><a class="btn primary" href="/login.html">Entrar</a></div>' : ''}</section>`;
      const admin = isAdmin() ? `
        <section class="panel" aria-labelledby="acUsersH">
          <div class="section-head"><h2 id="acUsersH">Usuários</h2><button class="btn small primary" type="button" id="acNewUser">${icon('plus')}Novo usuário</button></div>
          <div id="acUsers"><p class="explain">Carregando…</p></div>
          <p class="explain"><b>Admin</b>: tudo, inclusive configurar a placa, zonas e usuários. <b>Visualizador</b>: acompanha as telas e só mexe na própria conta.</p>
        </section>
        <section class="panel" aria-labelledby="acSetH">
          <div class="section-head"><h2 id="acSetH">Acesso ao painel</h2></div>
          <div id="acSettings"><p class="explain">Carregando…</p></div>
        </section>` : '';
      return `<div class="head"><div><h1>Conta e acesso</h1><p class="sub">${esc(intro)}</p></div></div>
        <div class="${admin ? 'cols ac-cols' : 'ac-single'}">
          <div class="${admin ? 'c5 ' : ''}stack">${mine}</div>
          ${admin ? `<div class="c7 stack">${admin}</div>` : ''}
        </div>`;
    },
    after() {
      if (isUser()) bindMine();
      if (isAdmin()) { loadUsers(); loadSettings(); $('#acNewUser').addEventListener('click', () => userForm(null)); }
    },
    refresh() {},
  };

  /* ---------- perfil, senha e sessões ---------- */
  function bindMine() {
    const pf = $('#acProfile');
    pf.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = pf.querySelector('.form-err');
      err.textContent = '';
      try {
        acc.me = { ...acc.me, ...(await api('PATCH', '/api/auth/me', { display_name: $('#acName').value, email: $('#acEmail').value })) };
        renderUserMenu();
        toast('Perfil salvo.');
      } catch (ex) { err.textContent = ex.message; }
    });
    const pw = $('#acPw');
    const req = () => {
      const n = $('#acPwNew').value, c = $('#acPwConf').value;
      $('#acPwReq [data-req="len"]').classList.toggle('ok', n.length >= 8);
      $('#acPwReq [data-req="same"]').classList.toggle('ok', n.length > 0 && n === c);
    };
    pw.addEventListener('input', req);
    pw.addEventListener('click', (e) => {
      const t = e.target.closest('[data-reveal]');
      if (!t) return;
      const input = $(`#${t.dataset.reveal}`);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      t.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
      t.setAttribute('aria-pressed', String(show));
      t.innerHTML = icon(show ? 'eyeOff' : 'eye');
    });
    pw.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = pw.querySelector('.form-err');
      err.textContent = '';
      try {
        checkNewPassword($('#acPwNew').value, $('#acPwConf').value);
        await api('POST', '/api/auth/change-password', { currentPassword: $('#acPwCur').value, newPassword: $('#acPwNew').value });
        pw.reset();
        req();
        toast('Senha alterada. Os outros aparelhos saíram da sua conta.');
        loadSessions();
      } catch (ex) { err.textContent = ex.message; }
    });
    $('#acSessOthers').addEventListener('click', async () => {
      try {
        const r = await api('POST', '/api/auth/logout-all');
        toast(r.closed ? `${r.closed} ${r.closed === 1 ? 'sessão encerrada' : 'sessões encerradas'}.` : 'Não havia outras sessões.');
        loadSessions();
      } catch (ex) { toast(ex.message); }
    });
    $('#acSess').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-sess]');
      if (!b) return;
      try { await api('DELETE', `/api/auth/sessions/${b.dataset.sess}`); toast('Sessão encerrada.'); loadSessions(); } catch (ex) { toast(ex.message); }
    });
    loadSessions();
  }

  async function loadSessions() {
    if (!$('#acSess')) return;
    try { acc.sessions = (await api('GET', '/api/auth/sessions')).sessions; } catch { acc.sessions = []; }
    const list = acc.sessions;
    $('#acSessCount').textContent = list.length ? `${list.length} ${list.length === 1 ? 'aparelho' : 'aparelhos'}` : '';
    setHTML($('#acSess'), list.map((s) => `<li class="sess${s.current ? ' current' : ''}">
        ${icon(/Android|iOS/.test(s.device) ? 'phone' : 'device', 'sess-ic')}
        <div class="sess-body"><strong>${esc(s.device)}</strong>${s.current ? ' <span class="tag good">Sessão atual</span>' : ''}
          <span class="s">${esc(s.ip_address || 'IP desconhecido')} · último acesso ${esc(fmtAgo(s.last_seen_at))}</span></div>
        ${s.current ? '' : `<button class="quiet danger-text" type="button" data-sess="${s.id}" aria-label="Encerrar a sessão de ${esc(s.device)}">Encerrar</button>`}
      </li>`).join('') || '<li class="explain">Nenhuma sessão.</li>');
    $('#acSessOthers').disabled = list.filter((s) => !s.current).length === 0;
  }

  /* ---------- gerenciar usuários ---------- */
  const myId = () => (isUser() ? acc.me.id : null);
  const activeAdmins = () => acc.users.filter((u) => u.role === 'admin' && u.is_active).length;
  const isLastAdmin = (u) => u.role === 'admin' && u.is_active && activeAdmins() <= 1;

  async function loadUsers() {
    try { acc.users = (await api('GET', '/api/users')).users; } catch (ex) { setHTML($('#acUsers'), `<p class="warn">${esc(ex.message)}</p>`); return; }
    renderUsers();
  }
  function renderUsers() {
    const rows = acc.users.map((u) => {
      const self = u.id === myId();
      const lockDel = self ? 'Você não pode excluir a própria conta.' : isLastAdmin(u) ? 'Último administrador ativo: não pode ser excluído.' : '';
      return `<tr>
        <td class="u-who-cell"><div class="u-who"><span class="avatar-sm" aria-hidden="true">${esc((u.display_name || u.username)[0].toUpperCase())}</span>
          <span><strong>${esc(u.display_name)}</strong>${self ? ' <span class="you">você</span>' : ''}<span class="s">@${esc(u.username)}${u.email ? ` · ${esc(u.email)}` : ''}</span></span></div></td>
        <td data-label="Papel"><span class="role-tag ${u.role}">${ROLE_LABEL[u.role]}</span></td>
        <td data-label="Status"><span class="state ${u.is_active ? 'on' : 'off'}"><i></i>${u.is_active ? 'Ativo' : 'Desativado'}</span>${u.must_change_password ? '<span class="s">senha provisória</span>' : ''}</td>
        <td data-label="Último acesso" class="num-cell">${u.last_login_at ? esc(fmtAgo(u.last_login_at)) : 'nunca'}</td>
        <td class="u-acts">
          <button class="quiet" type="button" data-u-edit="${u.id}" title="Editar" aria-label="Editar ${esc(u.display_name)}">${icon('edit')}<span class="lbl">Editar</span></button>
          <button class="quiet" type="button" data-u-reset="${u.id}" title="Redefinir senha" aria-label="Redefinir a senha de ${esc(u.display_name)}">${icon('key')}<span class="lbl">Redefinir senha</span></button>
          <span class="tip-wrap" title="${esc(lockDel || 'Excluir')}"><button class="quiet danger-text" type="button" data-u-del="${u.id}" aria-label="Excluir ${esc(u.display_name)}" ${lockDel ? `disabled aria-disabled="true" aria-describedby="del-why-${u.id}"` : ''}>${icon('trash')}<span class="lbl">Excluir</span></button>
          ${lockDel ? `<span class="sr-only" id="del-why-${u.id}">${esc(lockDel)}</span>` : ''}</span>
        </td></tr>`;
    }).join('');
    setHTML($('#acUsers'), `<table class="u-table"><thead><tr><th scope="col">Usuário</th><th scope="col">Papel</th><th scope="col">Status</th><th scope="col">Último acesso</th><th scope="col"><span class="sr-only">Ações</span></th></tr></thead><tbody>${rows}</tbody></table>`);
    $('#acUsers').onclick = (e) => {
      const ed = e.target.closest('[data-u-edit]'), rs = e.target.closest('[data-u-reset]'), dl = e.target.closest('[data-u-del]');
      const find = (el, k) => acc.users.find((u) => u.id === Number(el.dataset[k]));
      if (ed) userForm(find(ed, 'uEdit'));
      if (rs) resetForm(find(rs, 'uReset'));
      if (dl && !dl.disabled) deleteUser(find(dl, 'uDel'));
    };
  }

  function userForm(u) {
    const editing = Boolean(u);
    const self = editing && u.id === myId();
    const last = editing && isLastAdmin(u);
    modal({
      title: editing ? `Editar ${u.display_name}` : 'Novo usuário',
      submit: editing ? 'Salvar alterações' : 'Criar usuário',
      body: `${editing ? `<p class="modal-lead">@${esc(u.username)}</p>` : field('nuUser', 'Usuário (para entrar)', '<input type="text" id="nuUser" maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="ex.: avaliador.ana" required aria-describedby="nuUser-hint">', '3 a 32 caracteres: letras minúsculas, números, ponto, _ ou -.')}
        ${field('nuName', 'Nome de exibição', `<input type="text" id="nuName" maxlength="60" value="${esc(u?.display_name ?? '')}" placeholder="ex.: Profa. Ana Lima" required>`)}
        ${field('nuEmail', 'E-mail', `<input type="email" id="nuEmail" maxlength="120" inputmode="email" value="${esc(u?.email ?? '')}" placeholder="opcional">`)}
        ${editing ? '' : field('nuPass', 'Senha inicial', passInput('nuPass', 'new-password', 'required aria-describedby="nuPass-hint"'), PW_HINT)}
        <fieldset class="field role-pick"><legend>Papel</legend>
          <label class="radio"><input type="radio" name="nuRole" value="viewer" ${(u?.role ?? 'viewer') === 'viewer' ? 'checked' : ''} ${last || self ? 'disabled' : ''}><span><b>Visualizador</b><span class="s">acompanha as telas; não configura nada</span></span></label>
          <label class="radio"><input type="radio" name="nuRole" value="admin" ${u?.role === 'admin' ? 'checked' : ''}><span><b>Admin</b><span class="s">configura a placa, zonas, e-mail e usuários</span></span></label>
          ${last ? '<p class="hint">Último administrador ativo: crie outro admin antes de mudar o papel.</p>' : self ? '<p class="hint">Peça a outro admin para mudar o seu papel.</p>' : ''}
        </fieldset>
        ${editing ? `<label class="check"><input type="checkbox" id="nuActive" ${u.is_active ? 'checked' : ''} ${self || last ? 'disabled' : ''}> Conta ativa (desativar tira o acesso na hora)</label>`
          : '<label class="check"><input type="checkbox" id="nuMust" checked> Exigir troca de senha no primeiro acesso</label>'}`,
      async onSubmit(form) {
        const role = form.querySelector('input[name="nuRole"]:checked')?.value ?? u?.role ?? 'viewer';
        const body = { display_name: val(form, 'nuName'), email: val(form, 'nuEmail'), role };
        if (editing) {
          if (!self && !last) body.is_active = form.querySelector('#nuActive').checked;
          await api('PATCH', `/api/users/${u.id}`, body);
          toast('Usuário atualizado.');
        } else {
          Object.assign(body, { username: val(form, 'nuUser'), password: val(form, 'nuPass'), must_change_password: form.querySelector('#nuMust').checked });
          if (body.password.length < 8) throw new Error('A senha inicial precisa de pelo menos 8 caracteres.');
          const created = await api('POST', '/api/users', body);
          toast(`Usuário @${created.username} criado.`);
        }
        loadUsers();
      },
    });
  }

  function resetForm(u) {
    modal({
      title: `Redefinir a senha de ${u.display_name}`,
      submit: 'Redefinir senha',
      body: `<p class="modal-lead">A pessoa sai de todos os aparelhos na hora e entra de novo com a senha abaixo.</p>
        ${field('rpPass', 'Nova senha', passInput('rpPass', 'new-password', 'required aria-describedby="rpPass-hint"'), PW_HINT)}
        <label class="check"><input type="checkbox" id="rpMust" checked> Exigir troca de senha no próximo acesso</label>`,
      async onSubmit(form) {
        if (val(form, 'rpPass').length < 8) throw new Error('A senha precisa de pelo menos 8 caracteres.');
        await api('POST', `/api/users/${u.id}/reset-password`, { password: val(form, 'rpPass'), must_change_password: form.querySelector('#rpMust').checked });
        toast(`Senha de @${u.username} redefinida.`);
        loadUsers();
      },
    });
  }

  function deleteUser(u) {
    modal({
      title: 'Excluir usuário?',
      submit: 'Excluir usuário',
      danger: true,
      body: `<p class="modal-lead"><b>${esc(u.display_name)}</b> (@${esc(u.username)}) perde o acesso na hora e a conta não pode ser recuperada. Para tirar o acesso só por um tempo, use <b>Editar → Conta ativa</b>.</p>`,
      async onSubmit() {
        await api('DELETE', `/api/users/${u.id}`);
        toast(`@${u.username} excluído.`);
        loadUsers();
      },
    });
  }

  /* ---------- configurações de acesso ---------- */
  async function loadSettings() {
    try { acc.settings = await api('GET', '/api/auth/settings'); } catch (ex) { setHTML($('#acSettings'), `<p class="warn">${esc(ex.message)}</p>`); return; }
    renderSettings();
  }
  function renderSettings() {
    const s = acc.settings;
    const opt = (v, cur, label) => `<option value="${v}" ${Number(cur) === v ? 'selected' : ''}>${label}</option>`;
    setHTML($('#acSettings'), `<div class="set-row">
        <div class="set-k" id="ttlK">Duração da sessão<span class="s">depois disso, o aparelho pede login de novo</span></div>
        <div class="seg" role="radiogroup" aria-labelledby="ttlK">${[1, 8, 24, 168].map((h) => `<button type="button" role="radio" aria-checked="${s.session_ttl_hours === h}" class="${s.session_ttl_hours === h ? 'on' : ''}" data-ttl="${h}">${TTL_LABEL[h]}</button>`).join('')}</div>
      </div>
      <div class="set-row">
        <label class="set-k" for="acDemo">Modo demonstração<span class="s">qualquer pessoa com o endereço vê as telas de monitoramento sem login</span></label>
        <label class="switch"><input type="checkbox" role="switch" id="acDemo" ${s.allow_public_readonly ? 'checked' : ''}><span aria-hidden="true"></span></label>
      </div>
      <p class="${s.allow_public_readonly ? 'warn' : 'explain'}" id="acDemoNote">${s.allow_public_readonly
        ? '<b>Ligado.</b> As telas abrem sem login. Comandos no dispositivo, zonas, e-mail, usuários e configurações continuam exigindo login de administrador.'
        : 'Comandos no dispositivo e edição de dados continuam exigindo login de administrador mesmo com o modo ligado. Útil durante uma apresentação; desligue depois.'}</p>
      <div class="set-row">
        <div class="set-k">Bloqueio por senha errada<span class="s">por aparelho e por usuário; responde "muitas tentativas"</span></div>
        <div class="set-pair">
          <label class="sr-only" for="acMax">Tentativas antes do bloqueio</label>
          <select id="acMax">${[3, 5, 10].map((n) => opt(n, s.max_login_attempts, `${n} tentativas`)).join('')}</select>
          <label class="sr-only" for="acLock">Tempo de bloqueio</label>
          <select id="acLock">${[1, 5, 15, 30].map((n) => opt(n, s.lockout_minutes, `bloqueia ${n} min`)).join('')}</select>
        </div>
      </div>`);
    /* delegação: os ouvintes valem para cada novo HTML, sem acumular */
    const el = $('#acSettings');
    const save = async (patch, msg) => {
      try { acc.settings = await api('PATCH', '/api/auth/settings', patch); toast(msg); } catch (ex) { toast(ex.message); }
      renderSettings();
    };
    el.onclick = (e) => {
      const b = e.target.closest('[data-ttl]');
      if (b) save({ session_ttl_hours: Number(b.dataset.ttl) }, `Novas sessões duram ${TTL_LABEL[b.dataset.ttl]}.`);
    };
    el.onchange = (e) => {
      if (e.target.id === 'acDemo') save({ allow_public_readonly: e.target.checked }, e.target.checked ? 'Modo demonstração ligado.' : 'Modo demonstração desligado.');
      if (e.target.id === 'acMax') save({ max_login_attempts: Number(e.target.value) }, 'Política de bloqueio salva.');
      if (e.target.id === 'acLock') save({ lockout_minutes: Number(e.target.value) }, 'Política de bloqueio salva.');
    };
  }

  return { loadMe, installFetchGuard, renderUserMenu, view, isAdmin, canWrite, get me() { return acc.me; } };
}
