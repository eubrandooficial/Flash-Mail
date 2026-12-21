'use strict';
// Nenhum console.* neste arquivo: assim senha, token e respostas nunca vazam.

const API = 'https://api.mail.tm';
const K = { accounts: 'flashmail:accounts', active: 'flashmail:activeId', last: 'flashmail:lastCreation',
  theme: 'flashmail:theme', forget: 'flashmail:forget' };
const COOLDOWN = 10 * 60 * 1000;

// Credenciais NÃO ficam neste estado: são lidas do localStorage só na hora do uso.
const state = { active: null, msgs: [], known: new Set(), read: new Set(), ctl: null, timer: 0,
  busy: false, fails: 0, loading: false, creating: false, modalCtl: null, confirming: false };
const live = new Set(); // requisições em andamento

const $ = id => document.getElementById(id);
function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'onclick') node.addEventListener('click', v);
    else node.setAttribute(k, v);
  }
  node.append(...kids);
  return node;
}
const btn = (iconName, label, onclick, cls = '') =>
  el('button', { class: cls || 'action', type: 'button', onclick }, icon(iconName), label);
const dots = () => el('span', { class: 'dots', 'aria-label': 'verificando' }, el('i'), el('i'), el('i'));
let noticeTimer;
function notify(text) {
  $('notice').textContent = text;
  $('notice').hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6000);
}

/* ---------- armazenamento ---------- */
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { notify('Não foi possível salvar neste navegador.'); } }
};
function accounts() {
  try {
    const list = JSON.parse(store.get(K.accounts) || '[]');
    return Array.isArray(list) ? list.filter(a => a && a.id && a.address) : [];
  } catch { return []; }
}
const saveAccounts = list => store.set(K.accounts, JSON.stringify(list));
const getAccount = id => accounts().find(a => a.id === id);
const patch = (id, changes) => saveAccounts(accounts().map(a => a.id === id ? { ...a, ...changes } : a));

/* ---------- API ---------- */
class ApiError extends Error {
  constructor(status) { super('api'); this.status = status; } // 0 = rede ou timeout
}
async function api(path, { method = 'GET', body, token, signal } = {}) {
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  live.add(ctl);
  const timeout = setTimeout(abort, 10000);
  const headers = { Accept: 'application/ld+json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  try {
    const res = await fetch(API + path, { method, headers, body: body && JSON.stringify(body),
      signal: ctl.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new ApiError(res.status);
    return res.status === 204 ? null : await res.json();
  } catch (e) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    throw e instanceof ApiError ? e : new ApiError(0);
  } finally {
    clearTimeout(timeout);
    live.delete(ctl);
    signal?.removeEventListener('abort', abort);
  }
}

// Faz login com a senha salva. Só marca "expirado" se o serviço recusar o login.
async function login(id, signal) {
  const acc = getAccount(id);
  try {
    if (!acc?.password) throw new ApiError(401);
    const data = await api('/token', { method: 'POST', body: { address: acc.address, password: acc.password }, signal });
    patch(id, { token: data.token, expired: false, ...(store.get(K.forget) === '1' && { password: undefined }) });
    return data.token;
  } catch (e) {
    if (e.status === 401) patch(id, { expired: true, token: undefined });
    throw e;
  }
}

async function authed(id, path, opts = {}) {
  const token = getAccount(id)?.token || await login(id, opts.signal);
  try {
    return await api(path, { ...opts, token });
  } catch (e) {
    if (e.status !== 401) throw e;
    return api(path, { ...opts, token: await login(id, opts.signal) });
  }
}

/* ---------- geração de credenciais ---------- */
// Sorteio sem viés usando crypto (nunca Math.random).
function randomInt(max) {
  const limit = 2 ** 32 - (2 ** 32 % max), buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % max;
}
const randomString = (chars, n) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join('');
const LOWER = 'abcdefghijklmnopqrstuvwxyz', DIGITS = '0123456789';
function password() {
  let p;
  do { p = randomString(LOWER + LOWER.toUpperCase() + DIGITS, 24); }
  while (!/[a-zA-Z]/.test(p) || !/\d/.test(p));
  return p;
}

/* ---------- criação e exclusão ---------- */
const remaining = () => Math.max(0, Math.min(COOLDOWN, (Number(store.get(K.last)) || 0) + COOLDOWN - Date.now()));

function tick() {
  const rem = remaining(), s = Math.ceil(rem / 1000);
  const label = rem ? `Aguarde ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : 'Novo e-mail';
  $('newLabel').textContent = state.creating ? 'Criando' : label;
  $('new').disabled = state.creating || rem > 0;
  $('ring').style.strokeDashoffset = rem ? (rem / COOLDOWN) * 100 : 0;
  $('ring').parentNode.style.visibility = rem ? 'visible' : 'hidden';
  const again = $('recreate');
  if (again) again.disabled = $('new').disabled;
}

async function create(replaceId) {
  if (state.creating || remaining()) return;
  state.creating = true;
  tick();
  const run = async () => {
    if (remaining()) return; // outra aba criou enquanto esperávamos
    const data = await api('/domains');
    const list = Array.isArray(data) ? data : data['hydra:member'];
    const domains = list.filter(d => d.isActive === true && !d.isPrivate).map(d => d.domain);
    if (!domains.length) throw new ApiError(0);
    const address = `flash${randomString(LOWER + DIGITS, 8)}@${domains[randomInt(domains.length)]}`;
    if (!/^[a-z0-9]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/.test(address)) throw new ApiError(0);
    const pass = password();
    const made = await api('/accounts', { method: 'POST', body: { address, password: pass } });
    store.set(K.last, String(Date.now())); // só depois do sucesso
    const others = accounts().filter(a => a.id !== replaceId);
    saveAccounts([...others, { id: made.id, address, password: pass, createdAt: Date.now() }]);
    try { await login(made.id); } catch { /* o polling tenta de novo */ }
    select(made.id);
    if (others.length >= 5) notify('Você já tem mais de 5 endereços. Que tal excluir os que não usa?');
  };
  try {
    await (navigator.locks ? navigator.locks.request('flashmail-create', run) : run());
  } catch (e) {
    notify(e.status === 429 ? 'Muitas tentativas. Aguarde um minuto e tente de novo.'
      : 'Não foi possível criar o e-mail agora. Tente novamente em instantes.');
  } finally {
    state.creating = false;
    tick();
  }
}

async function removeAccount(id) {
  const acc = getAccount(id); // cópia local só para pedir a exclusão
  const rest = accounts().filter(a => a.id !== id);
  saveAccounts(rest); // sai do navegador imediatamente
  if (state.active === id) select(rest[0]?.id || null); else render();
  if (!acc || acc.expired) return;
  const path = '/accounts/' + encodeURIComponent(id), method = 'DELETE';
  const relogin = async () => (await api('/token', { method: 'POST', body: { address: acc.address, password: acc.password } })).token;
  try {
    try { await api(path, { method, token: acc.token || await relogin() }); }
    catch (e) {
      if (e.status !== 401 || !acc.password) throw e;
      await api(path, { method, token: await relogin() });
    }
  } catch { notify('Removido deste navegador, mas o serviço não confirmou a exclusão.'); }
}

/* ---------- troca de conta e polling ---------- */
function select(id) {
  clearTimeout(state.timer);
  state.ctl?.abort(); // cancela tudo da conta anterior
  closeModal();
  Object.assign(state, { active: id, ctl: new AbortController(), msgs: [], known: new Set(),
    busy: false, fails: 0, loading: true, confirming: false });
  store.set(K.active, id || '');
  render();
  poll();
}

async function poll() {
  clearTimeout(state.timer);
  const id = state.active, ctl = state.ctl;
  if (!id || state.busy || document.hidden || ctl.signal.aborted || getAccount(id)?.expired) return;
  state.busy = true;
  if ($('checking')) $('checking').hidden = false;
  let delay = 10000;
  const stale = () => ctl !== state.ctl || id !== state.active;
  try {
    const data = await authed(id, '/messages', { signal: ctl.signal });
    if (stale()) return; // resposta atrasada: descarta
    state.msgs = Array.isArray(data) ? data : data['hydra:member'] || [];
    state.loading = false;
    state.fails = 0;
    $('offline').hidden = true;
    if ($('modal').hidden) renderList();
    else { // com o modal aberto, só atualiza o aviso de novas
      const n = state.msgs.filter(m => !state.known.has(m.id)).length;
      if ($('badge')) $('badge').textContent = n ? `${n} nova(s)` : '';
    }
  } catch (e) {
    if (stale() || e.name === 'AbortError') return;
    if (getAccount(id)?.expired) return render();
    delay = Math.min(8000 * 2 ** state.fails++, 60000);
    if (e.status === 429) notify('Limite do serviço atingido. Aguarde um pouco.');
    else $('offline').hidden = false;
  } finally {
    if (!stale()) {
      state.busy = false;
      if ($('checking')) $('checking').hidden = true;
      state.timer = setTimeout(poll, delay);
    }
  }
}

/* ---------- interface ---------- */
function renderSidebar() {
  $('accounts').replaceChildren(...accounts().map(a => {
    const b = el('button', { type: 'button', class: 'account' + (a.id === state.active ? ' active' : ''),
      title: a.address, onclick: () => select(a.id) },
      icon(a.expired ? 'clock' : 'mail'), el('span', { text: a.address }));
    if (a.expired) b.append(el('small', { class: 'error', text: 'expirado' }));
    return el('li', {}, b);
  }));
}

function empty(title, hint) {
  return el('div', { class: 'empty' }, icon('mail'), el('h3', { text: title }), el('p', { text: hint }));
}

function render() {
  renderSidebar();
  const acc = getAccount(state.active);
  if (!acc) {
    $('view').replaceChildren(empty('Nenhum endereço ainda', 'Use o botão "Novo e-mail" para começar'));
    return;
  }
  const copy = btn('copy', 'Copiar', async () => {
    try {
      await navigator.clipboard.writeText(acc.address);
      const mark = icon('check');
      mark.classList.add('swap', 'copied');
      copy.firstChild.replaceWith(mark);
      setTimeout(() => copy.firstChild.replaceWith(icon('copy')), 1500);
    } catch { notify('Não foi possível copiar. Selecione o endereço manualmente.'); }
  });
  const askDelete = btn('trash', 'Excluir', () => { state.confirming = true; render(); }, 'danger');
  const parts = [el('div', { class: 'row' }, el('span', { class: 'grow address', text: acc.address }), copy, askDelete)];

  if (state.confirming) {
    parts.push(el('div', { class: 'box', role: 'alertdialog' },
      el('p', { text: 'Excluir este endereço e todas as mensagens? Não dá para desfazer.' }),
      el('div', { class: 'row' },
        btn('trash', 'Excluir endereço', () => removeAccount(acc.id), 'danger'),
        btn('back', 'Cancelar', () => { state.confirming = false; render(); }))));
  }
  if (acc.expired) {
    const again = btn('refresh', 'Recriar', () => create(acc.id));
    again.id = 'recreate';
    parts.push(el('div', { class: 'box' },
      el('p', { text: 'Este endereço expirou. Recriar gera um endereço novo.' }),
      el('div', { class: 'row' }, again, btn('x', 'Remover', () => removeAccount(acc.id)))));
  } else {
    const checking = dots();
    checking.id = 'checking';
    checking.hidden = !state.busy;
    parts.push(el('div', { class: 'row' }, el('span', { id: 'badge', class: 'grow muted' }), checking,
      btn('refresh', 'Atualizar', poll)), el('div', { id: 'list' }));
  }
  $('view').replaceChildren(...parts);
  if (!acc.expired) renderList();
  tick();
}

const date = s => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); };
const sender = m => m.from?.name ? `${m.from.name} <${m.from.address}>` : m.from?.address || 'Remetente desconhecido';

function renderList() {
  const list = $('list');
  if (!list) return;
  if ($('badge')) $('badge').textContent = '';
  if (state.loading) return list.replaceChildren(dots());
  if (!state.msgs.length) return list.replaceChildren(empty('Nenhum e-mail ainda', 'Compartilhe este endereço para começar a receber'));
  const focused = [...list.children].indexOf(document.activeElement);
  list.replaceChildren(...state.msgs.map(m => {
    const cls = 'message' + (m.seen || state.read.has(m.id) ? '' : ' unread') + (state.known.has(m.id) ? '' : ' fresh');
    state.known.add(m.id);
    return el('button', { type: 'button', class: cls, onclick: () => openMessage(m) },
      el('span', { class: 'muted', text: `${sender(m)}, ${date(m.createdAt)}` }),
      el('strong', { text: m.subject || '(sem assunto)' }),
      el('span', { class: 'muted', text: m.intro || '' }));
  }));
  list.children[focused]?.focus();
}

/* ---------- sanitização ---------- */
const ALLOWED = new Set('p br a strong b em i u ul ol li blockquote code pre h1 h2 h3 h4 h5 h6 img table thead tbody tr th td hr'.split(' '));
// Removidas com todo o conteúdo. Outras tags fora da lista perdem só a "casca".
const DROP = new Set('script style iframe object embed form input button svg math link meta base head title noscript template textarea select frame frameset applet audio video'.split(' '));

function safeUrl(value, protocols) {
  const s = (value || '').trim();
  if (!/^(https?:|mailto:)/i.test(s)) return null; // nada relativo, data:, javascript: etc.
  try {
    const url = new URL(s);
    return protocols.includes(url.protocol) ? url.href : null;
  } catch { return null; }
}

// Não copia o HTML: reconstrói nó a nó, criando só o que está na lista.
function sanitize(html, showImages) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = document.createDocumentFragment();
  let blocked = 0;
  (function walk(from, to, depth) {
    if (depth > 200) throw new Error('profundo demais');
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { to.append(document.createTextNode(node.data)); continue; }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.localName;
      if (DROP.has(tag)) continue;
      if (!ALLOWED.has(tag)) { walk(node, to, depth + 1); continue; }
      const copyAttr = (target, name, pattern) => {
        const v = node.getAttribute(name);
        if (v !== null && (!pattern || pattern.test(v))) target.setAttribute(name, v);
      };
      if (tag === 'img') {
        const src = safeUrl(node.getAttribute('src'), ['https:']);
        if (!src) continue;
        if (!showImages) { // nem cria o <img>, para nada ser baixado
          blocked++;
          to.append(el('span', { class: 'blocked', text: 'imagem bloqueada' }));
          continue;
        }
        const img = document.createElement('img');
        copyAttr(img, 'alt'); copyAttr(img, 'title');
        copyAttr(img, 'width', /^\d{1,4}$/); copyAttr(img, 'height', /^\d{1,4}$/);
        img.src = src;
        to.append(img);
        continue;
      }
      const clean = document.createElement(tag);
      if (tag === 'a') {
        const href = safeUrl(node.getAttribute('href'), ['http:', 'https:', 'mailto:']);
        if (href) clean.setAttribute('href', href);
        copyAttr(clean, 'title');
        clean.setAttribute('target', '_blank');
        clean.setAttribute('rel', 'noopener noreferrer nofollow');
      }
      if (tag === 'td' || tag === 'th') { copyAttr(clean, 'colspan', /^\d{1,2}$/); copyAttr(clean, 'rowspan', /^\d{1,2}$/); }
      walk(node, clean, depth + 1);
      to.append(clean);
    }
  })(doc.body, out, 0);
  return { out, blocked };
}

function renderBody(msg, showImages) {
  const box = $('mBody');
  const plain = () => el('pre', { class: 'plain', text: typeof msg.text === 'string' && msg.text ? msg.text : 'Mensagem sem conteúdo em texto.' });
  try {
    const html = Array.isArray(msg.html) ? msg.html.join('') : ''; // a API manda uma lista
    if (!html.trim()) return box.replaceChildren(plain());
    const { out, blocked } = sanitize(html, showImages);
    if (!out.textContent.trim() && !out.querySelector('img, .blocked')) return box.replaceChildren(plain());
    box.replaceChildren(out);
    if (blocked) {
      box.prepend(el('div', { class: 'box' },
        el('p', { text: 'Imagens externas bloqueadas. Ao mostrá-las, o remetente pode saber que o e-mail foi aberto (pixel de rastreamento).' }),
        btn('mail', 'Mostrar imagens', () => renderBody(msg, true))));
    }
  } catch {
    box.replaceChildren(plain());
  }
}

/* ---------- modal ---------- */
let opener;
async function openMessage(m) {
  const id = state.active;
  state.modalCtl?.abort();
  const ctl = state.modalCtl = new AbortController();
  opener = document.activeElement;
  $('mSubject').textContent = m.subject || '(sem assunto)';
  $('mMeta').textContent = `${sender(m)}, ${date(m.createdAt)}`;
  $('mBody').replaceChildren(dots());
  $('mDelete').onclick = () => deleteMessage(id, m.id);
  $('modal').hidden = false;
  $('mClose').focus();
  try {
    const full = await authed(id, '/messages/' + encodeURIComponent(m.id), { signal: ctl.signal });
    if (ctl !== state.modalCtl || id !== state.active) return;
    state.read.add(m.id);
    renderBody(full, false);
    if (full.attachments?.length) {
      $('mBody').append(el('p', { class: 'muted', text: 'Anexos: ' + full.attachments.map(a => a.filename || 'sem nome').join(', ') }));
    }
  } catch (e) {
    if (ctl !== state.modalCtl || e.name === 'AbortError') return;
    $('mBody').replaceChildren(el('p', { class: 'error', text: 'Não foi possível abrir a mensagem. Tente novamente.' }));
  }
}

function closeModal() {
  if ($('modal').hidden) return;
  state.modalCtl?.abort();
  state.modalCtl = null;
  $('modal').hidden = true;
  $('mBody').replaceChildren();
  renderList();
  if (opener?.isConnected) opener.focus();
}

async function deleteMessage(id, messageId) {
  const signal = state.ctl.signal;
  $('mDelete').disabled = true;
  try {
    await authed(id, '/messages/' + encodeURIComponent(messageId), { method: 'DELETE', signal });
    if (id !== state.active) return;
    state.ctl.abort(); // descarta um polling antigo que ainda traria a mensagem
    state.ctl = new AbortController();
    state.busy = false;
    state.msgs = state.msgs.filter(x => x.id !== messageId);
    closeModal();
    poll();
  } catch (e) {
    if (e.name !== 'AbortError') $('mBody').prepend(el('p', { class: 'error', text: 'Não foi possível excluir. Tente novamente.' }));
  } finally {
    $('mDelete').disabled = false;
  }
}

/* ---------- início ---------- */
function themeButton() {
  $('theme').replaceChildren(icon(document.documentElement.dataset.theme === 'oled' ? 'sun' : 'moon'));
}
document.querySelectorAll('[data-icon]').forEach(n => n.prepend(icon(n.dataset.icon)));
themeButton();
$('theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'oled' ? 'papel' : 'oled';
  document.documentElement.dataset.theme = next;
  store.set(K.theme, next);
  themeButton();
};
$('forget').checked = store.get(K.forget) === '1';
$('forget').onchange = e => store.set(K.forget, e.target.checked ? '1' : '0');
$('new').onclick = () => create();
$('mClose').onclick = closeModal;
$('modal').onclick = e => { if (e.target === $('modal')) closeModal(); };
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(state.timer); else poll();
});
addEventListener('pagehide', () => { clearTimeout(state.timer); state.ctl?.abort(); live.forEach(c => c.abort()); });
addEventListener('pageshow', e => { if (e.persisted) select(state.active); });
addEventListener('storage', e => { // reflete mudanças feitas em outras abas
  if (e.key === K.last) tick();
  if (e.key === K.accounts) {
    if (!getAccount(state.active)) select(accounts()[0]?.id || null); else renderSidebar();
  }
});
setInterval(tick, 1000);

(async function start() {
  const list = accounts();
  const saved = store.get(K.active);
  state.active = list.some(a => a.id === saved) ? saved : list[0]?.id || null;
  state.ctl = new AbortController();
  state.loading = true;
  state.busy = true; // segura o polling até terminar a revalidação
  const first = state.ctl;
  render();
  for (const a of list) {
    if (!a.password) continue; // senha esquecida: segue com o token salvo
    try { await login(a.id); } catch { /* rede: tenta de novo no polling; 401: já marcado */ }
    renderSidebar();
    await new Promise(r => setTimeout(r, 250));
  }
  if (state.ctl === first) { state.busy = false; render(); poll(); }
})();
