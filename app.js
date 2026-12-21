'use strict';
// Nenhum console.* neste arquivo: assim senha, token e respostas nunca vazam.

const API = 'https://api.guerrillamail.com/ajax.php';
const K = { accounts: 'voltz:accounts', active: 'voltz:activeId', last: 'voltz:lastCreation',
  theme: 'voltz:theme', senders: 'voltz:senders' };
const COOLDOWN = 10 * 60 * 1000;

// Credenciais NÃO ficam neste estado: são lidas do localStorage só na hora do uso.
const state = { active: null, msgs: [], known: new Set(), read: new Set(), ctl: null, timer: 0,
  busy: false, fails: 0, folder: 'inbox', query: '', loading: false, creating: false, modalCtl: null, confirming: false };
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
// Traz os dados da versão antiga (FlashMail) uma única vez, sem apagar nada.
(function migrate() {
  const pairs = [['flashmail:accounts', K.accounts], ['flashmail:activeId', K.active],
    ['flashmail:lastCreation', K.last], ['flashmail:senders', K.senders]];
  for (const [from, to] of pairs) {
    const old = store.get(from);
    if (old !== null && store.get(to) === null) store.set(to, old);
  }
})();
function accounts() {
  try {
    const list = JSON.parse(store.get(K.accounts) || '[]');
    return Array.isArray(list) ? list.filter(a => a && a.id && a.user && a.address) : [];
  } catch { return []; }
}
const saveAccounts = list => store.set(K.accounts, JSON.stringify(list));
const getAccount = id => accounts().find(a => a.id === id);
const patch = (id, changes) => saveAccounts(accounts().map(a => a.id === id ? { ...a, ...changes } : a));

/* ---------- API (Guerrilla Mail) ---------- */
class ApiError extends Error {
  constructor(status) { super('api'); this.status = status; } // 0 = rede ou timeout
}
// GET simples, sem cabeçalhos extras, para não exigir preflight de CORS.
async function gm(params, signal) {
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  live.add(ctl);
  const timeout = setTimeout(abort, 10000);
  try {
    const res = await fetch(API + '?' + new URLSearchParams(params), { signal: ctl.signal,
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new ApiError(res.status);
    return await res.json();
  } catch (e) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    throw e instanceof ApiError ? e : new ApiError(0);
  } finally {
    clearTimeout(timeout);
    live.delete(ctl);
    signal?.removeEventListener('abort', abort);
  }
}

// Abre uma sessão e aponta para a caixa do usuário. Devolve o sid_token.
async function openBox(user, signal) {
  const first = await gm({ f: 'get_email_address', lang: 'en' }, signal);
  const set = await gm({ f: 'set_email_user', email_user: user, lang: 'en', sid_token: first.sid_token }, signal);
  if (!String(set.email_addr).startsWith(user + '@')) throw new ApiError(0);
  return set.sid_token || first.sid_token;
}

// Os assuntos chegam com entidades HTML; aqui viram texto puro.
const decode = v => new DOMParser().parseFromString(String(v || ''), 'text/html').documentElement.textContent;
const convert = m => ({ id: String(m.mail_id), from: { address: decode(m.mail_from) }, subject: decode(m.mail_subject),
  intro: decode(m.mail_excerpt), seen: Number(m.mail_read) === 1, createdAt: Number(m.mail_timestamp) * 1000 });

async function authed(id, path, { method = 'GET', signal } = {}, retry = true) {
  const acc = getAccount(id);
  if (!acc) throw new ApiError(404);
  let sid = acc.sid;
  if (!sid) { sid = await openBox(acc.user, signal); patch(id, { sid }); }
  const mail = decodeURIComponent(path.split('/')[2] || '');
  const params = !mail ? { f: 'check_email', seq: 0 }
    : method === 'DELETE' ? { f: 'del_email', 'email_ids[]': mail } : { f: 'fetch_email', email_id: mail };
  const data = await gm({ ...params, sid_token: sid }, signal);
  // Sessão vencida: a lista não vem ou vem de outra caixa. Abre de novo e repete uma vez.
  const lost = !data || (!mail && (!Array.isArray(data.list) || (data.email && !data.email.startsWith(acc.user + '@'))))
    || (mail && method === 'GET' && data.mail_body === undefined);
  if (lost) {
    if (!retry) throw new ApiError(0);
    patch(id, { sid: undefined });
    return authed(id, path, { method, signal }, false);
  }
  if (data.sid_token && data.sid_token !== sid) patch(id, { sid: data.sid_token }); // o serviço pode trocar o token
  if (!mail) return data.list.map(convert);
  if (method === 'DELETE') return null;
  const body = String(data.mail_body);
  return /<[a-z!\/]/i.test(body) ? { html: [body] } : { html: [], text: decode(body) };
}

/* ---------- geração de credenciais ---------- */
// Sorteio sem viés usando crypto (nunca Math.random).
function randomInt(max) {
  const limit = 2 ** 32 - (2 ** 32 % max), buf = new Uint32Array(1);
  do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
  return buf[0] % max;
}
const randomString = (chars, n) => Array.from({ length: n }, () => chars[randomInt(chars.length)]).join('');
const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/* ---------- criação e exclusão ---------- */
const remaining = () => Math.max(0, Math.min(COOLDOWN, (Number(store.get(K.last)) || 0) + COOLDOWN - Date.now()));

function tick() {
  const rem = remaining(), s = Math.ceil(rem / 1000);
  const label = rem ? `Aguarde ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : 'Novo e-mail';
  $('newLabel').textContent = state.creating ? 'Criando' : label;
  $('new').disabled = state.creating || rem > 0;
  $('bar').style.transform = `scaleX(${rem ? rem / COOLDOWN : 0})`;
  const again = $('recreate');
  if (again) again.disabled = $('new').disabled;
}

async function create() {
  if (state.creating || remaining()) return;
  state.creating = true;
  tick();
  const run = async () => {
    if (remaining()) return; // outra aba criou enquanto esperávamos
    const user = 'unk' + randomString(CHARS, 12); // longo, para ser difícil de adivinhar
    const sid = await openBox(user);
    store.set(K.last, String(Date.now())); // só depois do sucesso
    const others = accounts();
    saveAccounts([...others, { id: user, user, sid, address: user + '@sharklasers.com' }]);
    select(user);
    if (others.length >= 5) notify('Você já tem mais de 5 endereços. Que tal remover os que não usa?');
  };
  try {
    await (navigator.locks ? navigator.locks.request('unknown-create', run) : run());
  } catch (e) {
    notify(e.status === 429 ? 'Muitas tentativas. Aguarde um minuto e tente de novo.'
      : 'Não foi possível criar o e-mail agora. Tente novamente em instantes.');
  } finally {
    state.creating = false;
    tick();
  }
}

async function removeAccount(id) {
  const acc = getAccount(id);
  const rest = accounts().filter(a => a.id !== id);
  saveAccounts(rest);
  if (state.active === id) select(rest[0]?.id || null); else render();
  if (!acc?.sid) return;
  try { await gm({ f: 'forget_me', email_addr: acc.address, sid_token: acc.sid }); }
  catch { /* já saiu do navegador; as mensagens expiram sozinhas */ }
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
    renderList();
    if ($('badge')) $('badge').textContent = 'Verificado às ' + new Date().toLocaleTimeString('pt-BR');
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
    $('view').replaceChildren(empty('Nenhum endereço ainda', 'Toque em "Novo e-mail" para gerar o primeiro'));
    return;
  }
  const copy = btn('copy', 'Copiar', async () => {
    try {
      await navigator.clipboard.writeText(acc.address);
      const mark = icon('check');
      mark.classList.add('swap', 'copied');
      copy.firstChild.replaceWith(mark);
      notify('Endereço copiado.');
      setTimeout(() => copy.firstChild.replaceWith(icon('copy')), 1500);
    } catch { notify('Não foi possível copiar. Selecione o endereço manualmente.'); }
  });
  const askDelete = btn('trash', 'Excluir', () => { state.confirming = true; render(); }, 'danger');
  const domain = el('select', { 'aria-label': 'Domínio do endereço' },
    ...['sharklasers.com', 'guerrillamail.com', 'grr.la', 'pokemail.net', 'spam4.me'].map(d => el('option', { value: d, text: '@' + d })));
  domain.value = acc.address.split('@')[1];
  domain.onchange = () => { patch(acc.id, { address: acc.user + '@' + domain.value }); render(); };
  const parts = [el('div', { class: 'row' }, el('span', { class: 'grow address', text: acc.address }), copy, askDelete),
    el('label', { class: 'muted' }, 'Domínio do endereço: ', domain)];
  const search = el('input', { type: 'search', placeholder: 'Buscar mensagens', 'aria-label': 'Buscar mensagens' });
  search.value = state.query;
  search.oninput = () => { state.query = search.value; renderList(); };

  if (state.confirming) {
    parts.push(el('div', { class: 'box', role: 'alertdialog' },
      el('p', { text: 'Remover este endereço deste navegador? Não dá para desfazer.' }),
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
      btn('refresh', 'Atualizar', poll)), search, el('div', { id: 'list' }));
  }
  $('view').replaceChildren(...parts);
  if (!acc.expired) renderList();
  tick();
}

const date = s => { const d = new Date(s); return isNaN(d) ? '' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }); };
const sender = m => m.from?.name ? `${m.from.name} <${m.from.address}>` : m.from?.address || 'Remetente desconhecido';

/* ---------- pastas e detector de spam ---------- */
const FOLDERS = [['inbox', 'Entrada', 'inbox'], ['codes', 'Códigos', 'key'], ['promo', 'Promoções', 'tag'], ['spam', 'Spam', 'shield']];
function senderRules() {
  try { return JSON.parse(store.get(K.senders)) || {}; } catch { return {}; }
}
// Regras simples sobre remetente, assunto e prévia. Podem errar; a escolha manual vence.
function folderOf(m) {
  const manual = senderRules()[m.from.address];
  if (manual === 'spam') return 'spam';
  const text = `${m.subject} ${m.intro}`.toLowerCase();
  let score = 2 * (text.match(/ganhou|pr[eê]mio|sorteio|loteria|lottery|winner|you won|bitcoin|cripto|casino|aposta|viagra|empr[eé]stimo|heran[cç]a|renda extra|clique aqui|click here|act now|100% gr[aá]tis/g) || []).length;
  if (/[!$]{2,}/.test(m.subject)) score += 2;
  if (m.subject.length > 8 && /[A-Z]/.test(m.subject) && m.subject === m.subject.toUpperCase()) score += 2;
  if (/\d{5,}@/.test(m.from.address)) score += 1;
  if (!manual && score >= 4) return 'spam';
  if (/c[oó]digo|\bcode\b|verif|confirm|ativ[ae]|\botp\b|senha|password/.test(text)) return 'codes';
  if (/oferta|desconto|promo|newsletter|\bsale\b|\boff\b|cupom|unsubscribe|descadastr/.test(text)) return 'promo';
  return 'inbox';
}

function renderFolders() {
  $('folders').replaceChildren(...FOLDERS.map(([key, label, iconName]) => {
    const unread = state.msgs.filter(m => folderOf(m) === key && !m.seen && !state.read.has(m.id)).length;
    const b = btn(iconName, label, () => { state.folder = key; closeModal(); renderList(); }, key === state.folder ? 'folder active' : 'folder');
    if (unread) b.append(el('span', { class: 'count', text: String(unread) }));
    return b;
  }));
}

function renderList() {
  renderFolders();
  const list = $('list');
  if (!list) return;
  if (state.loading) return list.replaceChildren(dots());
  const q = state.query.toLowerCase();
  const shown = state.msgs.filter(m => folderOf(m) === state.folder && `${m.from.address} ${m.subject} ${m.intro}`.toLowerCase().includes(q));
  if (!shown.length) return list.replaceChildren(empty('Nada por aqui', 'As mensagens desta pasta aparecem sozinhas'));
  const focused = [...list.children].indexOf(document.activeElement);
  let enter = 0;
  list.replaceChildren(...shown.map(m => {
    const isNew = !state.known.has(m.id);
    const cls = 'message' + (m.seen || state.read.has(m.id) ? '' : ' unread') + (isNew ? ' fresh' : '');
    state.known.add(m.id);
    const row = el('button', { type: 'button', class: cls, onclick: () => openMessage(m) },
      el('span', { class: 'avatar', text: (m.from.address[0] || '?').toUpperCase() }),
      el('span', { class: 'who', text: m.from.address }),
      el('small', { class: 'muted', text: date(m.createdAt) }),
      el('strong', { text: m.subject || '(sem assunto)' }),
      el('span', { class: 'muted intro', text: m.intro || '' }));
    if (isNew) row.style.setProperty('--i', String(Math.min(enter++, 8))); // CSSOM não é bloqueado pela CSP
    return row;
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
  const spamLabel = () => { $('mSpam').textContent = folderOf(m) === 'spam' ? 'Não é spam' : 'Marcar como spam'; };
  spamLabel();
  $('mSpam').onclick = () => {
    store.set(K.senders, JSON.stringify({ ...senderRules(), [m.from.address]: folderOf(m) === 'spam' ? 'inbox' : 'spam' }));
    spamLabel();
    renderList();
  };
  $('mDelete').onclick = () => deleteMessage(id, m.id);
  $('modal').hidden = false;
  $('mClose').focus();
  try {
    const full = await authed(id, '/messages/' + encodeURIComponent(m.id), { signal: ctl.signal });
    if (ctl !== state.modalCtl || id !== state.active) return;
    state.read.add(m.id);
    renderList();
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
  $('theme').replaceChildren(icon(document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon'));
}
document.querySelectorAll('[data-icon]').forEach(n => n.prepend(icon(n.dataset.icon)));
themeButton();
$('theme').onclick = () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  store.set(K.theme, next);
  themeButton();
};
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

// Tela inicial ou aplicativo, conforme o endereço (#app).
function route() {
  const app = location.hash === '#app';
  $('home').hidden = app;
  $('app').hidden = !app;
  document.body.dataset.view = app ? 'app' : 'home';
  const target = !app && location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
  if (target) target.scrollIntoView(); else scrollTo(0, 0);
}
addEventListener('hashchange', route);
const reveal = new IntersectionObserver(entries => entries.forEach(e => {
  if (e.isIntersecting) { e.target.classList.add('in'); reveal.unobserve(e.target); }
}));
document.querySelectorAll('.reveal').forEach(n => reveal.observe(n));
route();

const saved = store.get(K.active);
select(accounts().some(a => a.id === saved) ? saved : accounts()[0]?.id || null);
