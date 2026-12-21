'use strict';
// Zero console.*: Nenhuma credencial, mensagem ou token vaza em logs de console.

// Endpoint do MailDrop (GraphQL aberto, estável, sem necessidade de API key que possa expor o cliente)
const API = 'https://api.maildrop.cc/graphql';
const K = {
  accounts: 'voltz:accounts',
  active: 'voltz:activeId',
  last: 'voltz:lastCreation',
  theme: 'voltz:theme',
  senders: 'voltz:senders'
};
const COOLDOWN = 10 * 60 * 1000; // 10 minutos entre criações

const state = {
  active: null,
  msgs: [],
  known: new Set(),
  read: new Set(),
  ctl: null,
  timer: 0,
  busy: false,
  fails: 0,
  folder: 'inbox',
  query: '',
  loading: false,
  creating: false,
  modalCtl: null,
  confirming: false
};
const live = new Set();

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
const dots = () => el('span', { class: 'dots', 'aria-label': 'carregando' }, el('i'), el('i'), el('i'));

let noticeTimer;
function notify(text) {
  const n = $('notice');
  if (!n) return;
  n.textContent = text;
  n.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { n.hidden = true; }, 5000);
}

/* ---------- armazenamento local ---------- */
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { notify('Não foi possível salvar no navegador.'); } }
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

/* ---------- geração segura de credenciais ---------- */
function randomString(chars, n) {
  const limit = 2 ** 32 - (2 ** 32 % chars.length);
  const buf = new Uint32Array(1);
  return Array.from({ length: n }, () => {
    do { crypto.getRandomValues(buf); } while (buf[0] >= limit);
    return chars[buf[0] % chars.length];
  }).join('');
}
const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/* ---------- cliente GraphQL MailDrop ---------- */
class ApiError extends Error {
  constructor(status) { super('api'); this.status = status; }
}

async function maildropGql(query, variables = {}, signal) {
  const ctl = new AbortController();
  const abort = () => ctl.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort);
  live.add(ctl);
  const timeout = setTimeout(abort, 10000);

  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ query, variables }),
      signal: ctl.signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer'
    });
    if (!res.ok) throw new ApiError(res.status);
    const json = await res.json();
    if (json.errors && json.errors.length) throw new ApiError(500);
    return json.data;
  } catch (e) {
    if (signal?.aborted) throw new DOMException('cancelado', 'AbortError');
    throw e instanceof ApiError ? e : new ApiError(0);
  } finally {
    clearTimeout(timeout);
    live.delete(ctl);
    signal?.removeEventListener('abort', abort);
  }
}

// Obtém o alias de recebimento mascarado do MailDrop (altinbox)
async function getMailboxAlias(mailbox, signal) {
  try {
    const data = await maildropGql(
      `query GetAlt($mailbox: String!) { altinbox(mailbox: $mailbox) }`,
      { mailbox },
      signal
    );
    return data?.altinbox ? `${data.altinbox}@maildrop.cc` : `${mailbox}@maildrop.cc`;
  } catch {
    return `${mailbox}@maildrop.cc`;
  }
}

/* ---------- criação e gerenciamento ---------- */
const remaining = () => Math.max(0, Math.min(COOLDOWN, (Number(store.get(K.last)) || 0) + COOLDOWN - Date.now()));

function tick() {
  const rem = remaining();
  const s = Math.ceil(rem / 1000);
  const label = rem ? `Aguarde ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : 'Novo e-mail';
  const newBtn = $('new');
  if (newBtn) {
    $('newLabel').textContent = state.creating ? 'Criando...' : label;
    newBtn.disabled = state.creating || rem > 0;
  }
  const bar = $('bar');
  if (bar) bar.style.transform = `scaleX(${rem ? rem / COOLDOWN : 0})`;
  const again = $('recreate');
  if (again) again.disabled = newBtn.disabled;
}

async function create() {
  if (state.creating || remaining()) return;
  state.creating = true;
  tick();

  const run = async () => {
    if (remaining()) return;
    // Identificador pseudoaleatório longo para que a caixa seja imprevisível
    const mailbox = 'unk' + randomString(CHARS, 12);
    // Usa o alias do MailDrop para mascaramento, ou o próprio identificador
    const publicAddress = await getMailboxAlias(mailbox);

    store.set(K.last, String(Date.now()));
    const current = accounts();
    saveAccounts([...current, { id: mailbox, user: mailbox, address: publicAddress }]);
    select(mailbox);
    if (current.length >= 5) notify('Você tem 5 endereços salvos. Remova os que não usa mais.');
  };

  try {
    await (navigator.locks ? navigator.locks.request('voltz-create', run) : run());
  } catch {
    notify('Não foi possível gerar um e-mail agora. Tente em alguns instantes.');
  } finally {
    state.creating = false;
    tick();
  }
}

function removeAccount(id) {
  const rest = accounts().filter(a => a.id !== id);
  saveAccounts(rest);
  if (state.active === id) select(rest[0]?.id || null);
  else render();
}

/* ---------- seleção e polling ---------- */
function select(id) {
  clearTimeout(state.timer);
  state.ctl?.abort();
  closeModal();
  Object.assign(state, {
    active: id,
    ctl: new AbortController(),
    msgs: [],
    known: new Set(),
    busy: false,
    fails: 0,
    loading: true,
    confirming: false
  });
  store.set(K.active, id || '');
  render();
  poll();
}

async function poll() {
  clearTimeout(state.timer);
  const id = state.active;
  const ctl = state.ctl;
  if (!id || state.busy || document.hidden || ctl.signal.aborted) return;

  state.busy = true;
  if ($('checking')) $('checking').hidden = false;
  let delay = 9000;

  const stale = () => ctl !== state.ctl || id !== state.active;

  try {
    const data = await maildropGql(
      `query GetInbox($mailbox: String!) {
        inbox(mailbox: $mailbox) {
          id
          subject
          date
          headerfrom
        }
      }`,
      { mailbox: id },
      ctl.signal
    );

    if (stale()) return;

    const list = data?.inbox || [];
    state.msgs = list.map(m => ({
      id: String(m.id),
      from: { address: m.headerfrom || 'Remetente anônimo' },
      subject: m.subject || '(sem assunto)',
      intro: '',
      createdAt: m.date || new Date().toISOString()
    }));

    state.loading = false;
    state.fails = 0;
    $('offline').hidden = true;
    renderList();
    if ($('badge')) $('badge').textContent = 'Verificado às ' + new Date().toLocaleTimeString('pt-BR');
  } catch (e) {
    if (stale() || e.name === 'AbortError') return;
    delay = Math.min(8000 * 2 ** state.fails++, 60000);
    $('offline').hidden = false;
  } finally {
    if (!stale()) {
      state.busy = false;
      if ($('checking')) $('checking').hidden = true;
      state.timer = setTimeout(poll, delay);
    }
  }
}

/* ---------- interface e renderização ---------- */
function renderSidebar() {
  $('accounts').replaceChildren(...accounts().map(a => {
    const b = el('button', {
      type: 'button',
      class: 'account' + (a.id === state.active ? ' active' : ''),
      title: a.address,
      onclick: () => select(a.id)
    }, icon('mail'), el('span', { text: a.address }));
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
    $('view').replaceChildren(empty('Nenhum endereço criado', 'Toque em "Novo e-mail" para gerar sua caixa temporária'));
    return;
  }

  const copy = btn('copy', 'Copiar', async () => {
    try {
      await navigator.clipboard.writeText(acc.address);
      const mark = icon('check');
      mark.classList.add('swap', 'copied');
      copy.firstChild.replaceWith(mark);
      notify('Endereço copiado para a área de transferência.');
      setTimeout(() => copy.firstChild.replaceWith(icon('copy')), 1500);
    } catch {
      notify('Selecione e copie o endereço manualmente.');
    }
  });

  const askDelete = btn('trash', 'Excluir', () => { state.confirming = true; render(); }, 'danger');
  const search = el('input', { type: 'search', placeholder: 'Buscar mensagens', 'aria-label': 'Buscar mensagens' });
  search.value = state.query;
  search.oninput = () => { state.query = search.value; renderList(); };

  const parts = [
    el('div', { class: 'row' }, el('span', { class: 'grow address', text: acc.address }), copy, askDelete)
  ];

  if (state.confirming) {
    parts.push(el('div', { class: 'box', role: 'alertdialog' },
      el('p', { text: 'Remover este endereço do navegador? As mensagens nele não poderão ser recuperadas.' }),
      el('div', { class: 'row' },
        btn('trash', 'Confirmar exclusão', () => removeAccount(acc.id), 'danger'),
        btn('back', 'Cancelar', () => { state.confirming = false; render(); }))));
  }

  const checking = dots();
  checking.id = 'checking';
  checking.hidden = !state.busy;

  parts.push(
    el('div', { class: 'row' }, el('span', { id: 'badge', class: 'grow muted' }), checking, btn('refresh', 'Atualizar', poll)),
    search,
    el('div', { id: 'list' })
  );

  $('view').replaceChildren(...parts);
  renderList();
  tick();
}

const dateStr = s => {
  const d = new Date(s);
  return isNaN(d) ? '' : d.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
};

/* ---------- filtros e pastas ---------- */
const FOLDERS = [
  ['inbox', 'Entrada', 'inbox'],
  ['codes', 'Códigos', 'key'],
  ['promo', 'Promoções', 'tag'],
  ['spam', 'Spam', 'shield']
];

function senderRules() {
  try { return JSON.parse(store.get(K.senders)) || {}; } catch { return {}; }
}

function folderOf(m) {
  const manual = senderRules()[m.from.address];
  if (manual) return manual;
  const text = `${m.subject} ${m.intro}`.toLowerCase();
  if (/c[oó]digo|\bcode\b|verif|confirm|ativ[ae]|\botp\b|pin\b|senha|token/i.test(text)) return 'codes';
  if (/promo|oferta|desconto|news|cupom|sale|gr[aá]tis/i.test(text)) return 'promo';
  if (/loteria|pr[eê]mio|bitcoin|cripto|casino|aposta|urgente|ganhou/i.test(text)) return 'spam';
  return 'inbox';
}

function renderFolders() {
  $('folders').replaceChildren(...FOLDERS.map(([key, label, iconName]) => {
    const unread = state.msgs.filter(m => folderOf(m) === key && !state.read.has(m.id)).length;
    const b = btn(iconName, label, () => {
      state.folder = key;
      closeModal();
      renderList();
    }, key === state.folder ? 'folder active' : 'folder');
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
  const shown = state.msgs.filter(m => folderOf(m) === state.folder && `${m.from.address} ${m.subject}`.toLowerCase().includes(q));

  if (!shown.length) return list.replaceChildren(empty('Caixa vazia', 'Aguardando novas mensagens chegarem neste endereço'));

  list.replaceChildren(...shown.map(m => {
    const isUnread = !state.read.has(m.id);
    const row = el('button', {
      type: 'button',
      class: 'message' + (isUnread ? ' unread' : ''),
      onclick: () => openMessage(m)
    },
      el('span', { class: 'avatar', text: (m.from.address[0] || '?').toUpperCase() }),
      el('span', { class: 'who', text: m.from.address }),
      el('small', { class: 'muted', text: dateStr(m.createdAt) }),
      el('strong', { text: m.subject || '(sem assunto)' }),
      el('span', { class: 'muted intro', text: 'Toque para abrir a mensagem' })
    );
    return row;
  }));
}

/* ---------- sanitização segura de HTML (anti-XSS) ---------- */
const ALLOWED = new Set('p br a strong b em i u ul ol li blockquote code pre h1 h2 h3 h4 h5 h6 table thead tbody tr th td hr'.split(' '));
const DROP = new Set('script style iframe object embed form input button svg math link meta base noscript textarea select'.split(' '));

function safeUrl(value) {
  const s = (value || '').trim();
  if (!/^(https?:|mailto:)/i.test(s)) return null;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') ? u.href : null;
  } catch { return null; }
}

function sanitize(html, allowImages) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out = document.createDocumentFragment();
  let blocked = 0;

  (function walk(from, to, depth) {
    if (depth > 150) return;
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) { to.append(document.createTextNode(node.data)); continue; }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;

      const tag = node.localName;
      if (DROP.has(tag)) continue;

      if (tag === 'img') {
        const src = safeUrl(node.getAttribute('src'));
        if (!src) continue;
        if (!allowImages) {
          blocked++;
          to.append(el('span', { class: 'blocked', text: 'imagem protegida' }));
          continue;
        }
        const img = document.createElement('img');
        img.src = src;
        img.alt = node.getAttribute('alt') || 'imagem';
        to.append(img);
        continue;
      }

      if (!ALLOWED.has(tag)) { walk(node, to, depth + 1); continue; }

      const clean = document.createElement(tag);
      if (tag === 'a') {
        const href = safeUrl(node.getAttribute('href'));
        if (href) clean.setAttribute('href', href);
        clean.setAttribute('target', '_blank');
        clean.setAttribute('rel', 'noopener noreferrer nofollow');
      }
      walk(node, clean, depth + 1);
      to.append(clean);
    }
  })(doc.body, out, 0);

  return { out, blocked };
}

function renderBody(msg, allowImages) {
  const box = $('mBody');
  const plainText = msg.data || msg.text || '';
  const plainEl = () => el('pre', { class: 'plain', text: plainText || 'Mensagem sem conteúdo em texto.' });

  try {
    const html = msg.html || '';
    if (!html.trim()) return box.replaceChildren(plainEl());

    const { out, blocked } = sanitize(html, allowImages);
    if (!out.textContent.trim() && !out.querySelector('img, .blocked')) return box.replaceChildren(plainEl());

    box.replaceChildren(out);
    if (blocked) {
      box.prepend(el('div', { class: 'box' },
        el('p', { text: 'Imagens externas bloqueadas para prevenir rastreamento.' }),
        btn('mail', 'Carregar imagens', () => renderBody(msg, true))));
    }
  } catch {
    box.replaceChildren(plainEl());
  }
}

/* ---------- modal de leitura ---------- */
async function openMessage(m) {
  const id = state.active;
  state.modalCtl?.abort();
  const ctl = state.modalCtl = new AbortController();

  $('mSubject').textContent = m.subject || '(sem assunto)';
  $('mMeta').textContent = `${m.from.address}, ${dateStr(m.createdAt)}`;
  $('mBody').replaceChildren(dots());

  const spamLabel = () => { $('mSpam').textContent = folderOf(m) === 'spam' ? 'Não é spam' : 'Mover para spam'; };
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
    const data = await maildropGql(
      `query GetMessage($mailbox: String!, $id: String!) {
        message(mailbox: $mailbox, id: $id) {
          id
          subject
          date
          headerfrom
          data
          html
        }
      }`,
      { mailbox: id, id: m.id },
      ctl.signal
    );

    if (ctl !== state.modalCtl || id !== state.active) return;
    state.read.add(m.id);
    renderList();

    const full = data?.message || { data: 'Mensagem vazia.' };
    renderBody(full, false);
  } catch (e) {
    if (ctl !== state.modalCtl || e.name === 'AbortError') return;
    $('mBody').replaceChildren(el('p', { class: 'error', text: 'Não foi possível ler o corpo do e-mail.' }));
  }
}

function closeModal() {
  if ($('modal').hidden) return;
  state.modalCtl?.abort();
  state.modalCtl = null;
  $('modal').hidden = true;
  $('mBody').replaceChildren();
  renderList();
}

async function deleteMessage(mailbox, messageId) {
  $('mDelete').disabled = true;
  try {
    await maildropGql(
      `mutation DelMessage($mailbox: String!, $id: String!) {
        delete(mailbox: $mailbox, id: $id)
      }`,
      { mailbox, id: messageId },
      state.ctl?.signal
    );

    state.msgs = state.msgs.filter(x => x.id !== messageId);
    closeModal();
    renderList();
  } catch {
    $('mBody').prepend(el('p', { class: 'error', text: 'Erro ao remover mensagem do servidor.' }));
  } finally {
    $('mDelete').disabled = false;
  }
}

/* ---------- eventos globais e inicialização ---------- */
function themeButton() {
  const current = document.documentElement.dataset.theme;
  $('theme').replaceChildren(icon(current === 'dark' ? 'sun' : 'moon'));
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
  if (document.hidden) clearTimeout(state.timer);
  else poll();
});

setInterval(tick, 1000);

function route() {
  const app = location.hash === '#app';
  $('home').hidden = app;
  $('app').hidden = !app;
  document.body.dataset.view = app ? 'app' : 'home';
  const target = !app && location.hash.length > 1 ? document.getElementById(location.hash.slice(1)) : null;
  if (target) target.scrollIntoView();
  else scrollTo(0, 0);
}
addEventListener('hashchange', route);

const reveal = new IntersectionObserver(entries => entries.forEach(e => {
  if (e.isIntersecting) { e.target.classList.add('in'); reveal.unobserve(e.target); }
}));
document.querySelectorAll('.reveal').forEach(n => reveal.observe(n));

route();

// Inicialização da primeira conta ou leitura do localStorage
const saved = store.get(K.active);
const existing = accounts();
select(existing.some(a => a.id === saved) ? saved : (existing[0]?.id || null));