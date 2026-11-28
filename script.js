/* ============================================================
   SCRIPT.JS — логика платформы вишлистов
   ---------------------------------------------------------------
   СОДЕРЖИМОЕ:
   1.  Настройки и константы (пароль хозяина, эндпоинты)
   2.  Хранилище: jsonblob.com (общая база) + localStorage (резерв)
   3.  Стандартный стартовый вишлист (6 примеров, см. «ЗАМЕНИТЕ»)
   4.  Навигация по вкладкам (три режима)
   5.  Экран «Текущий вишлист»: hero, статистика, сетка подарков
   6.  Фильтры ВСЕ / СВОБОДНЫЕ / ЗАНЯТЫ
   7.  Бронирование и снятие брони (с именем гостя / «Тайный друг»)
   8.  Каталог «Все вишлисты»
   9.  Конструктор: создание и РЕДАКТИРОВАНИЕ вишлиста (+ PIN)
   10. Режим хозяина (администратора)
   11. Темы оформления, ссылки, toast, автообновление, init
   ============================================================ */

'use strict';

/* ================================================================
   1. НАСТРОЙКИ И КОНСТАНТЫ
   ================================================================ */

/* ЗАМЕНИТЕ ПАРОЛЬ ХОЗЯИНА */
const OWNER_PASSWORD = 'Warten24680';

/* ЗАМЕНИТЕ при желании на свой бесплатный аккаунт хранилища.
   По умолчанию используется публичный jsonblob.com REST API. */
const BLOB_API = 'https://jsonblob.com/api/jsonBlob';

/* Интервал фонового обновления данных с сервера (мс) */
const REFRESH_MS = 20000;

/* ID общей базы платформы. Хранится в URL (?db=...) и localStorage.
   Первый посетитель создаёт blob и «зародышеывает» базу. */
const LS_DB_KEY   = 'wishlist_platform_db_id';
const LS_DATA_KEY = 'wishlist_platform_data';   // резервная копия всей базы
const LS_GUEST    = 'wishlist_guest_name';      // имя последнего гостя
const LS_ADMIN    = 'wishlist_admin_session';   // sessionStorage-флаг хозяина
const LS_MYLISTS  = 'wishlist_my_list_ids';     // какие списки созданы с этого браузера

/* Ключ доступа к jsonblob: без него GET чужого blob вернёт 404,
   поэтому ID blob'ов всегда возвращаются в заголовке Location. */
const BLOB_HEADERS = { 'Content-Type': 'application/json', 'Accept': 'application/json' };

/* ================================================================
   2. ХРАНИЛИЩЕ: СТРУКТУРА ДАННЫХ + СЕТЬ + РЕЗЕРВНАЯ КОПИЯ
   ----------------------------------------------------------------
   База (один jsonblob на всю платформу):
   {
     lists: {
       "<listId>": {
         id, owner, occasion, date, greeting, theme, pin, createdAt,
         blobId: null | "<id blob'а броней>",
         gifts: [ { id, name, price, desc, shopUrl, photoUrl, emoji } ]
       }
     },
     removed: ["<listId>", ...]          // помечены удалёнными хозяином
   }
   Брони каждого вишлиста хранятся в ОТДЕЛЬНОМ blob'е (list.blobId),
   чтобы пользователи не перезаписывали друг друга:
   { "<giftId>": { by: "Имя гостя", at: "ISO дата" } }
   ================================================================ */

let DB = { lists: {}, removed: [] };        // общая база (в памяти)
let BOOKS = {};                             // брони текущего вишлиста: { giftId: {by, at} }
let dbBlobId = null;                        // id blob'а общей базы
let currentListId = null;                   // открытый сейчас вишлист
let editingListId = null;                   // вишлист, который редактируем в конструкторе
let activeFilter = 'all';
let isAdmin = false;
let pendingBookGiftId = null;

const $  = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);

/* ---------- Чтение/запись локальной копии ---------- */
function loadLocal() {
  try {
    dbBlobId = new URLSearchParams(location.search).get('db') || localStorage.getItem(LS_DB_KEY);
    const raw = localStorage.getItem(LS_DATA_KEY);
    if (raw) DB = JSON.parse(raw);
  } catch (e) { console.warn('localStorage недоступен:', e); }
  if (!DB.lists) DB = { lists: {}, removed: [] };
  if (!Array.isArray(DB.removed)) DB.removed = [];
}
function saveLocal() {
  try {
    if (dbBlobId) localStorage.setItem(LS_DB_KEY, dbBlobId);
    localStorage.setItem(LS_DATA_KEY, JSON.stringify(DB));
  } catch (e) { console.warn('Не удалось сохранить резервную копию:', e); }
}

/* ---------- Сетевые операции (fetch) ---------- */
async function createBlob(data) {
  const r = await fetch(BLOB_API, { method: 'POST', headers: BLOB_HEADERS, body: JSON.stringify(data) });
  if (!r.ok) throw new Error('createBlob HTTP ' + r.status);
  const loc = r.headers.get('Location') || '';
  const id = loc.split('/').pop();
  if (!id) throw new Error('createBlob: нет ID в Location');
  return id;
}
async function getBlob(id) {
  const r = await fetch(BLOB_API + '/' + id);
  if (!r.ok) throw new Error('getBlob HTTP ' + r.status);
  return await r.json();
}
async function putBlob(id, data) {
  const r = await fetch(BLOB_API + '/' + id, { method: 'PUT', headers: BLOB_HEADERS, body: JSON.stringify(data) });
  if (!r.ok) throw new Error('putBlob HTTP ' + r.status);
}

/* Полная синхронизация базы с сервером (или создание новой) */
async function syncBase({ silent = false } = {}) {
  try {
    if (!dbBlobId) {
      /* Первый запуск платформы: создаём blob со стартовыми данными */
      seedStarterLists();
      dbBlobId = await createBlob(DB);
      saveLocal();
      updateUrlDb();
      if (!silent) toast('Создана новая общая база вишлистов 🎉');
      return true;
    }
    let remote = null;
    try { remote = await getBlob(dbBlobId); } catch (e) { remote = null; }

    if (remote && typeof remote === 'object' && remote.lists) {
      /* Merge: берём более свежие списки по updatedAt/createdAt,
         уважаем пометки об удалении */
      mergeRemote(remote);
      saveLocal();
      try { await putBlob(dbBlobId, DB); } catch (e) { /* не критично */ }
    } else {
      /* Сервер недоступен или blob потерян — работаем по резервной копии */
      if (!silent) toast('Облако недоступно — работаем по локальной копии 📴');
    }
    return true;
  } catch (e) {
    console.error(e);
    if (!silent) toast('Сеть недоступна, данные взяты из localStorage 💾');
    return false;
  }
}

function mergeRemote(remote) {
  const rmRemote = new Set(remote.removed || []);
  for (const [id, rl] of Object.entries(remote.lists || {})) {
    if (rmRemote.has(id) && !(DB.lists[id] && (DB.lists[id].updatedAt || '') > (rl.updatedAt || ''))) continue;
    const ll = DB.lists[id];
    if (!ll) { DB.lists[id] = rl; continue; }
    const lu = ll.updatedAt || ll.createdAt || '';
    const ru = rl.updatedAt || rl.createdAt || '';
    if (ru > lu) DB.lists[id] = rl;
  }
  DB.removed = Array.from(new Set([...(DB.removed || []), ...(remote.removed || [])]));
  /* Не даём «воскреснуть» спискам, удалённым хозяином локально */
  for (const id of DB.removed) delete DB.lists[id];
}

/* Сохранение базы на сервер с локальным резервом */
async function pushBase() {
  saveLocal();
  try {
    if (!dbBlobId) dbBlobId = await createBlob(DB);
    else await putBlob(dbBlobId, DB);
    updateUrlDb();
    return true;
  } catch (e) {
    console.error(e);
    toast('Сохранено локально (облако недоступно) 📴');
    return false;
  }
}

/* Загрузка броней конкретного вишлиста */
async function loadBooks(list) {
  BOOKS = {};
  if (list.blobId) {
    try { BOOKS = (await getBlob(list.blobId)) || {}; }
    catch (e) { BOOKS = JSON.parse(localStorage.getItem('wlb_' + list.id) || '{}'); }
  }
  localStorage.setItem('wlb_' + list.id, JSON.stringify(BOOKS));
}
async function saveBooks(list) {
  localStorage.setItem('wlb_' + list.id, JSON.stringify(BOOKS));
  try {
    if (!list.blobId) {
      list.blobId = await createBlob(BOOKS);
      await pushBase();
    } else {
      await putBlob(list.blobId, BOOKS);
    }
  } catch (e) {
    toast('Бронь сохранена локально (облако недоступно) 📴');
  }
}

function updateUrlDb() {
  const u = new URL(location.href);
  u.searchParams.set('db', dbBlobId);
  history.replaceState(null, '', u);
}

/* ================================================================
   3. СТАРТОВЫЕ ВИШЛИСТЫ (6 примеров + демо для каталога)
   ----------------------------------------------------------------
   ЗАМЕНИТЕ названия, цены, описания, ссылки и фото под себя.
   photoUrl — прямая ссылка на картинку; если пусто — показывается emoji.
   ================================================================ */

function starterWishlist() {
  const g = (name, price, desc, shopUrl, photoUrl, emoji) => ({ id: uid(), name, price, desc, shopUrl, photoUrl, emoji });
  return {
    id: 'starter-' + uid(),
    owner: 'Маша',                       /* ЗАМЕНИТЕ: имя владельца */
    occasion: 'День рождения • 25',      /* ЗАМЕНИТЕ: название праздника */
    date: '2026-12-05',                  /* ЗАМЕНИТЕ: дата события */
    greeting: 'Привет! Я очень жду этот праздник — выбирайте подарок из моего списка, а я буду искренне рада 🍵🍓',
    theme: 'matcha',
    pin: '',
    createdAt: new Date().toISOString(),
    blobId: null,
    gifts: [
      g('Матча-набор с венчиком', '2 400 ₽',
        'Ceremonial матча ~30 г, бамбуковый венчик часэн и пиала. Цвет — зелёный матовый, объём пиалы 250–300 мл.',
        'https://example.com/matcha-set', '', '🍵'),   /* ЗАМЕНИТЕ ссылку/фото */
      g('Механическая клавиатура', '7 900 ₽',
        'Компактная 65%, тёплые тактильные свитчи, кейкапы кремового цвета, подсветка мягкая белая. Без шума кликов!',
        'https://example.com/kbd', '', '⌨️'),
      g('Уютный вязаный плед', '3 500 ₽',
        'Крупная вязка, оттенок «матча с молоком», размер ~130×170 см, гипоаллергенная пряжа.',
        'https://example.com/blanket', '', '🧶'),
      g('Сертификат в книжный', '3 000 ₽',
        'Номинал от 3000 ₽, любой магазин сети. Мечтаю про листать новинки фэнтези и поэзию 📚',
        'https://example.com/bookshop', '', '📖'),
      g('Настольная игра', '2 800 ₽',
        'Кооперативная, на 2–5 игроков, 40–60 минут партия. Идеально для уютных вечеров.',
        'https://example.com/boardgame', '', '🎲'),
      g('Аромадиффузор', '1 900 ₽',
        'Ультразвуковой, пастельный корпус, аромат «клубника и ваниль». Автоотключение обязательен.',
        'https://example.com/diffuser', '', '🕯️'),
    ],
  };
}

/* Два демонстрационных вишлиста «от других пользователей»,
   чтобы каталог не был пустым. ЗАМЕНИТЕ или удалите при желании. */
function demoLists() {
  const now = new Date(Date.now() - 864e5).toISOString();
  return [
    {
      id: 'demo-leo', owner: 'Лео', occasion: 'Новый год', date: '2026-12-31',
      greeting: 'Пусть этот год будет крутым! Вот мой список желаний 🎄',
      theme: 'newyear', pin: '', createdAt: now, blobId: null,
      gifts: [
        { id: uid(), name: 'Гирлянда «тёплый свет»', price: '1 200 ₽', desc: '3 метра, медленный режим мерцания.', shopUrl: 'https://example.com/garland', photoUrl: '', emoji: '✨' },
        { id: uid(), name: 'Кружка с оленем', price: '800 ₽', desc: 'Керамика, 400 мл, можно в микроволновку.', shopUrl: 'https://example.com/mug', photoUrl: '', emoji: '☕' },
        { id: uid(), name: 'Пижama в клетку', price: '2 300 ₽', desc: 'Размер L, хлопок, тёмно-зелёная клетка.', shopUrl: 'https://example.com/pajama', photoUrl: '', emoji: '🎁' },
      ],
    },
    {
      id: 'demo-sofia', owner: 'София', occasion: 'Девичник ✨', date: '2026-12-20',
      greeting: 'Девочки, готовимся к празднику! Мои хотелки тут 🎀',
      theme: 'scrapbook', pin: '', createdAt: now, blobId: null,
      gifts: [
        { id: uid(), name: 'Бомбочки для ванны', price: '900 ₽', desc: 'Лаванда и роза, набор из 6 штук.', shopUrl: 'https://example.com/bombs', photoUrl: '', emoji: '🛁' },
        { id: uid(), name: 'Фотоальбом Polaroid', price: '1 700 ₽', desc: 'На 200 фото, крафтовая обложка.', shopUrl: 'https://example.com/album', photoUrl: '', emoji: '📸' },
      ],
    },
  ];
}

function seedStarterLists() {
  if (Object.keys(DB.lists).length === 0) {
    const s = starterWishlist();
    DB.lists[s.id] = s;
    rememberMyList(s.id);
    for (const d of demoLists()) DB.lists[d.id] = d;
  }
}

function rememberMyList(id) {
  try {
    const mine = JSON.parse(localStorage.getItem(LS_MYLISTS) || '[]');
    if (!mine.includes(id)) { mine.push(id); localStorage.setItem(LS_MYLISTS, JSON.stringify(mine)); }
  } catch (e) {}
}
function myLists() {
  try { return JSON.parse(localStorage.getItem(LS_MYLISTS) || '[]'); } catch (e) { return []; }
}

/* ================================================================
   4. НАВИГАЦИЯ ПО ВКЛАДКАМ (три режима без перезагрузки)
   ================================================================ */

function showView(name) {
  $('#viewCurrent').hidden = name !== 'current';
  $('#viewCatalog').hidden = name !== 'catalog';
  $('#viewCreate').hidden  = name !== 'create';
  $$('.nav-btn[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (name === 'catalog') renderCatalog();
}

$('#mainNav').addEventListener('click', (e) => {
  const btn = e.target.closest('.nav-btn');
  if (!btn) return;
  if (btn.id === 'ownerBtn') { openOwnerModal(); return; }
  if (btn.dataset.view === 'create' && !editingListId) resetBuilder();
  showView(btn.dataset.view);
});
$$('.foot-links a[data-view]').forEach(a =>
  a.addEventListener('click', (e) => { e.preventDefault(); showView(a.dataset.view); }));
$('#ownerFooterBtn').addEventListener('click', (e) => { e.preventDefault(); openOwnerModal(); });

/* ================================================================
   5. ЭКРАН «ТЕКУЩИЙ ВИШЛИСТ»
   ================================================================ */

function getList(id) { return DB.lists[id] || null; }

function fmtDate(iso) {
  if (!iso) return 'дата не указана';
  const d = new Date(iso + (iso.length === 10 ? 'T00:00:00' : ''));
  if (isNaN(d)) return iso;
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function openWishlist(id, { push = true } = {}) {
  const list = getList(id);
  if (!list) { toast('Вишлист не найден 😢'); return; }
  currentListId = id;
  await loadBooks(list);

  applyTheme(list.theme || 'matcha');
  $('#themeSelect').value = list.theme || 'matcha';

  /* Hero-шапка */
  $('#heroOwner').textContent = '#' + (list.owner || 'wishlist').toUpperCase().replace(/\s+/g, '');
  $('#heroDate').textContent = fmtDate(list.date);
  $('#heroTitle').textContent = 'ВИШЛИСТ · ' + (list.owner || '').toUpperCase();
  $('#heroBadge').textContent = (list.occasion || 'СПИСОК ЖЕЛАНИЙ') + ' • нажмите, чтобы забронировать';
  $('#heroGreeting').textContent = list.greeting || '';

  /* Кнопка редактирования видна хозяину сайта, автору (этот браузер) или если есть PIN */
  const canEdit = isAdmin || myLists().includes(id) || !!list.pin;
  $('#editFromViewBtn').hidden = !canEdit;

  renderGifts();
  showView('current');

  if (push) {
    const u = new URL(location.href);
    u.searchParams.set('list', id);
    history.replaceState(null, '', u);
  }
}

/* Статистика и счётчики фильтров */
function statsOf(list) {
  let free = 0, taken = 0;
  for (const g of list.gifts) (BOOKS[g.id] ? taken++ : free++);
  return { free, taken, total: list.gifts.length };
}
function renderStats(list) {
  const s = statsOf(list);
  $('#questStats').innerHTML = `
    <div class="stat-chip"><b>${s.total}</b>желаний</div>
    <div class="stat-chip"><b>${s.free}</b>свободно</div>
    <div class="stat-chip"><b>${s.taken}</b>занято</div>`;
  $('#cntAll').textContent = s.total;
  $('#cntFree').textContent = s.free;
  $('#cntTaken').textContent = s.taken;
}

/* Сетка карточек подарков (ретро-окна) */
function renderGifts() {
  const list = getList(currentListId);
  const grid = $('#giftGrid');
  if (!list) { grid.innerHTML = ''; return; }
  renderStats(list);

  const cards = list.gifts.filter(g => {
    if (activeFilter === 'free') return !BOOKS[g.id];
    if (activeFilter === 'taken') return !!BOOKS[g.id];
    return true;
  }).map(g => giftCardHTML(list, g)).join('');

  grid.innerHTML = cards;
  $('#currentEmpty').hidden = cards !== '';
}

function giftCardHTML(list, g) {
  const book = BOOKS[g.id];
  const photo = g.photoUrl
    ? `<img src="${esc(g.photoUrl)}" alt="${esc(g.name)}" loading="lazy" onerror="this.outerHTML='<span class=&quot;photo-emoji&quot;>🎁</span>'">`
    : `<span class="photo-emoji">${esc(g.emoji || '🎁')}</span>`;
  const who = book ? esc(book.by || 'Тайный друг') : '';
  const when = book && book.at ? new Date(book.at).toLocaleDateString('ru-RU') : '';
  return `
  <article class="window gift-card ${book ? 'taken' : ''}" data-gift="${g.id}">
    <div class="window-bar">
      <span class="wb-dots"><i></i><i></i><i></i></span>
      <span class="wb-title">${esc(list.occasion || 'ПОДАРОК.EXE')} :: ${esc(g.name)}</span>
      <span class="wb-x" aria-hidden="true">×</span>
    </div>
    <div class="window-body">
      <div class="gift-photo">
        ${photo}
        <div class="stamp"><span>ЗАБРОНИРОВАНО!</span></div>
      </div>
      <h3 class="gift-name">${esc(g.name)}</h3>
      <div class="gift-price">${esc(g.price || 'цена не указана')}</div>
      <p class="gift-desc">${esc(g.desc || '')}</p>
      <div class="book-info">🎀 Забронировал(а): <b>${who}</b>${when ? ' · ' + when : ''}</div>
      <div class="gift-actions">
        <a class="btn btn-green" href="${esc(g.shopUrl || '#')}" target="_blank" rel="noopener noreferrer">Где купить ↗</a>
        <button class="btn btn-pink book-btn" data-action="book" data-gift="${g.id}" type="button">Забронировать</button>
        <button class="btn btn-ghost unbook-btn" data-action="unbook" data-gift="${g.id}" type="button">Снять бронь</button>
        <button class="btn btn-red btn-small owner-force" data-action="force-unbook" data-gift="${g.id}" type="button">🔑 Снять любую бронь</button>
      </div>
    </div>
  </article>`;
}

/* ---------- 6. Фильтры ---------- */
$$('.pill[data-filter]').forEach(p => p.addEventListener('click', () => {
  activeFilter = p.dataset.filter;
  $$('.pill[data-filter]').forEach(x => x.classList.toggle('active', x === p));
  renderGifts();
}));

/* ================================================================
   7. БРОНИРОВАНИЕ / СНЯТИЕ БРОНИ
   ================================================================ */

$('#giftGrid').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const list = getList(currentListId);
  if (!list) return;
  const gid = btn.dataset.gift;
  const gift = list.gifts.find(g => g.id === gid);
  if (!gift) return;

  if (btn.dataset.action === 'book') {
    /* Перечитаем брони с сервера, чтобы не «перехватить» уже занятый подарок */
    await loadBooks(list);
    if (BOOKS[gid]) { renderGifts(); toast('Упс, этот подарок только что забронировали 😅'); return; }
    pendingBookGiftId = gid;
    $('#bmGiftName').textContent = '«' + gift.name + '»';
    $('#bmGuestName').value = localStorage.getItem(LS_GUEST) || '';
    $('#bookModal').hidden = false;
    $('#bmGuestName').focus();
  }

  if (btn.dataset.action === 'unbook') {
    if (!confirm('Снять бронь с этого подарка?')) return;
    delete BOOKS[gid];
    await saveBooks(list);
    renderGifts();
    toast('Бронь снята — подарок снова свободен ✅');
  }

  if (btn.dataset.action === 'force-unbook' && isAdmin) {
    if (!confirm('Хозяин: принудительно снять эту бронь?')) return;
    delete BOOKS[gid];
    await saveBooks(list);
    renderGifts();
    toast('Бронь принудительно снята 🔑');
  }
});

$('#bmConfirm').addEventListener('click', async () => {
  const list = getList(currentListId);
  if (!list || !pendingBookGiftId) return closeModal($('#bookModal'));
  const name = ($('#bmGuestName').value || '').trim() || 'Тайный друг';
  try { localStorage.setItem(LS_GUEST, name); } catch (e) {}
  BOOKS[pendingBookGiftId] = { by: name, at: new Date().toISOString() };
  await saveBooks(list);
  closeModal($('#bookModal'));
  renderGifts();
  toast(`Подарок забронирован для «${name}» 🎀`);
  pendingBookGiftId = null;
});
$('#bmCancel').addEventListener('click', () => closeModal($('#bookModal')));
$('#bookModalX').addEventListener('click', () => closeModal($('#bookModal')));
$('#bmGuestName').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#bmConfirm').click(); });

function closeModal(m) { m.hidden = true; }

/* ================================================================
   8. КАТАЛОГ «ВСЕ ВИШЛИСТЫ»
   ================================================================ */

async function renderCatalog() {
  const grid = $('#catalogGrid');
  const lists = Object.values(DB.lists)
    .filter(l => !DB.removed.includes(l.id))
    .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  $('#catalogEmpty').hidden = lists.length > 0;

  grid.innerHTML = lists.map(l => {
    /* Считаем брони из локального кэша (освежается при открытии) */
    let books = {};
    try { books = JSON.parse(localStorage.getItem('wlb_' + l.id) || '{}'); } catch (e) {}
    const taken = l.gifts.filter(g => books[g.id]).length;
    const free = l.gifts.length - taken;
    return `
    <article class="window cat-card" data-list="${l.id}">
      <div class="window-bar">
        <span class="wb-dots"><i></i><i></i><i></i></span>
        <span class="wb-title">${esc(l.owner)} — ${esc(l.occasion)}</span>
        <span class="wb-x" aria-hidden="true">×</span>
      </div>
      <div class="window-body">
        <div class="cat-owner">👤 ${esc(l.owner)}</div>
        <div class="cat-meta">
          <span>🎉 ${esc(l.occasion)}</span>
          <span>📅 ${fmtDate(l.date)}</span>
        </div>
        <div class="cat-counters">
          <span class="counter-free">✔ свободно: ${free}</span>
          <span class="counter-taken">✘ занято: ${taken}</span>
        </div>
        <div class="cat-theme-tag">Тема: ${themeLabel(l.theme)}</div>
        <div class="cat-actions">
          <button class="btn btn-pink" data-cat="open" type="button">Открыть вишлист</button>
          ${isAdmin ? '<button class="btn btn-red" data-cat="delete" type="button">🗑 Удалить вишлист</button>' : ''}
          ${(isAdmin || myLists().includes(l.id)) ? '<button class="btn btn-ghost" data-cat="edit" type="button">✏️ Редактировать</button>' : ''}
        </div>
      </div>
    </article>`;
  }).join('');
}

$('#catalogGrid').addEventListener('click', async (e) => {
  const card = e.target.closest('.cat-card');
  if (!card) return;
  const id = card.dataset.list;
  const btn = e.target.closest('[data-cat]');
  if (!btn) return;

  if (btn.dataset.cat === 'open') { await openWishlist(id); }

  if (btn.dataset.cat === 'delete' && isAdmin) {
    const l = getList(id);
    if (!l || !confirm(`Удалить вишлист «${l.owner} — ${l.occasion}» из общей базы?`)) return;
    delete DB.lists[id];
    DB.removed.push(id);
    await pushBase();
    renderCatalog();
    toast('Вишлист удалён 🗑');
  }

  if (btn.dataset.cat === 'edit') {
    if (isAdmin) { startEditing(id); return; }
    /* Автор: проверяем PIN, если он задан и список создан НЕ здесь */
    const l = getList(id);
    if (l && l.pin && !myLists().includes(id)) {
      const pin = prompt('Введите ваш PIN-код для редактирования (4 цифры):');
      if (pin !== l.pin) { toast('Неверный PIN ⛔'); return; }
    }
    startEditing(id);
  }
});

/* ================================================================
   9. КОНСТРУКТОР: СОЗДАНИЕ И РЕДАКТИРОВАНИЕ
   ================================================================ */

const DEFAULT_GIFT_ROW = { name: '', price: '', desc: '', shopUrl: '', photoUrl: '', emoji: '🎁' };

function giftRowHTML(index, g = DEFAULT_GIFT_ROW) {
  return `
  <div class="gift-row" data-row>
    <div class="gift-row-head">
      <span class="gift-row-num">🎁 Подарок №<span class="row-num">${index + 1}</span></span>
      <button class="row-del" type="button" title="Удалить карточку">× Удалить карточку</button>
    </div>
    <div class="row-grid">
      <label class="fl">Название *
        <input class="field r-name" maxlength="80" placeholder="Например: Матча-набор с венчиком" value="${esc(g.name)}">
      </label>
      <label class="fl">Примерная цена
        <input class="field r-price" maxlength="30" placeholder="2 400 ₽" value="${esc(g.price)}">
      </label>
      <label class="fl full">Подробное описание (цвет, размер, пожелания)
        <textarea class="field r-desc" rows="2" maxlength="400" placeholder="Ceremonial матча 30 г, пиала 250 мл, зелёный матовый…">${esc(g.desc)}</textarea>
      </label>
      <label class="fl">Ссылка на магазин
        <input class="field r-shop" type="url" placeholder="https://…" value="${esc(g.shopUrl)}">
      </label>
      <label class="fl">Фото (ссылка или из галереи)
        <div style="display:flex; gap:8px; align-items:center;">
          <input class="field r-photo" style="flex:1;" placeholder="https://… или загрузите файл" value="${esc(g.photoUrl)}">
          <label class="btn btn-ghost btn-small" style="cursor:pointer; margin:0; white-space:nowrap;">
            📁 Галерея
            <input type="file" accept="image/*" class="r-file" hidden>
          </label>
        </div>
      </label>
    </div>
  </div>`;
}
function addGiftRow(g) {
  const wrap = $('#giftRows');
  wrap.insertAdjacentHTML('beforeend', giftRowHTML(wrap.children.length, g));
  renumberRows();
}
function renumberRows() {
  $$('#giftRows .row-num').forEach((el, i) => el.textContent = i + 1);
}
$('#addGiftRow').addEventListener('click', () => addGiftRow());
$('#giftRows').addEventListener('click', (e) => {
  if (e.target.closest('.row-del')) {
    const rows = $$('#giftRows [data-row]');
    if (rows.length <= 1) { toast('Должен остаться хотя бы один подарок 🙂'); return; }
    e.target.closest('[data-row]').remove();
    renumberRows();
  }
});

$('#giftRows').addEventListener('change', (e) => {
  const fileInput = e.target.closest('.r-file');
  const file = fileInput && fileInput.files && fileInput.files.item(0);
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (ev) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const maxW = 450;
      const scale = Math.min(1, maxW / img.width);
      canvas.width = img.width * scale;
      canvas.height = img.height * scale;
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      const compressedBase64 = canvas.toDataURL('image/jpeg', 0.72);
      fileInput.closest('.fl').querySelector('.r-photo').value = compressedBase64;
      toast('Фото загружено и сжато 📸');
    };
    img.src = ev.target.result;
  };
  reader.readAsDataURL(file);
});

function resetBuilder() {
  editingListId = null;
  $('#builderTitle').textContent = 'Создать свой вишлист';
  $('#builderSub').textContent = 'Заполните анкету — платформа сохранит вишлист в общую базу и выдаст уникальную ссылку для друзей.';
  $('#builderBarTitle').textContent = 'NEW_WISHLIST.EXE';
  $('#fOwner').value = ''; $('#fOccasion').value = ''; $('#fDate').value = '';
  $('#fGreeting').value = ''; $('#fPin').value = ''; $('#fTheme').value = 'matcha';
  $('#cancelEdit').hidden = true;
  $('#giftRows').innerHTML = '';
  addGiftRow(); addGiftRow(); addGiftRow();
}

function startEditing(id) {
  const l = getList(id);
  if (!l) return;
  editingListId = id;
  $('#builderTitle').textContent = 'Редактирование вишлиста';
  $('#builderSub').textContent = `Изменения сохранятся по той же ссылке, которую вы уже отправляли друзьям.`;
  $('#builderBarTitle').textContent = 'EDIT_WISHLIST.EXE';
  $('#fOwner').value = l.owner; $('#fOccasion').value = l.occasion; $('#fDate').value = l.date || '';
  $('#fGreeting').value = l.greeting || ''; $('#fPin').value = l.pin || ''; $('#fTheme').value = l.theme || 'matcha';
  $('#cancelEdit').hidden = false;
  $('#giftRows').innerHTML = '';
  (l.gifts.length ? l.gifts : [DEFAULT_GIFT_ROW]).forEach(g => addGiftRow(g));
  showView('create');
}

$('#cancelEdit').addEventListener('click', () => {
  const id = editingListId;
  resetBuilder();
  if (id) openWishlist(id);
});

$('#builderForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const owner = $('#fOwner').value.trim();
  const occasion = $('#fOccasion').value.trim();
  if (!owner || !occasion) { toast('Заполните имя владельца и название праздника ✍️'); return; }

  const gifts = $$('#giftRows [data-row]').map(row => ({
    id: uid(),
    name: row.querySelector('.r-name').value.trim(),
    price: row.querySelector('.r-price').value.trim(),
    desc: row.querySelector('.r-desc').value.trim(),
    shopUrl: row.querySelector('.r-shop').value.trim(),
    photoUrl: row.querySelector('.r-photo').value.trim(),
    emoji: '🎁',
  })).filter(g => g.name);

  if (!gifts.length) { toast('Добавьте хотя бы один подарок с названием 🎁'); return; }

  if (editingListId && DB.lists[editingListId]) {
    /* ----- РЕЖИМ РЕДАКТИРОВАНИЯ: сохраняем по той же ссылке ----- */
    const old = DB.lists[editingListId];
    const oldIds = new Set(old.gifts.map(g => g.id));
    /* Сохраняем брони подарков, которые не удаляли (по совпадению названий
       считаем тот же подарок — проще всего сопоставить по имени+порядку) */
    const keptBooks = {};
    for (const g of gifts) {
      const match = old.gifts.find(og => og.name === g.name);
      if (match && BOOKS[match.id]) keptBooks[g.id] = BOOKS[match.id];
    }
    Object.assign(old, {
      owner, occasion,
      date: $('#fDate').value,
      greeting: $('#fGreeting').value.trim(),
      theme: $('#fTheme').value,
      pin: ($('#fPin').value || '').replace(/\D/g, '').slice(0, 4),
      gifts,
      updatedAt: new Date().toISOString(),
    });
    BOOKS = keptBooks;
    await saveBooks(old);
    await pushBase();
    toast('Вишлист обновлён — ссылка прежняя ✅');
    const id = editingListId;
    resetBuilder();
    await openWishlist(id);
  } else {
    /* ----- СОЗДАНИЕ НОВОГО ВИШЛИСТА ----- */
    const list = {
      id: 'wl-' + uid(),
      owner, occasion,
      date: $('#fDate').value,
      greeting: $('#fGreeting').value.trim(),
      theme: $('#fTheme').value,
      pin: ($('#fPin').value || '').replace(/\D/g, '').slice(0, 4),
      createdAt: new Date().toISOString(),
      blobId: null,
      gifts,
    };
    DB.lists[list.id] = list;
    rememberMyList(list.id);
    await pushBase();
    toast('Вишлист сохранён в общую базу 🎉');
    await openWishlist(list.id);
    copyShareLink(true);
  }
});

/* Тема прямо в конструкторе — мгновенное превью */
$('#fTheme').addEventListener('change', (e) => applyTheme(e.target.value));

/* ================================================================
   10. РЕЖИМ ХОЗИНА (администратора)
   ================================================================ */

function setAdmin(v) {
  isAdmin = v;
  document.body.classList.toggle('is-admin', v);
  $('#ownerBtn').classList.toggle('is-admin', v);
  $('#ownerBtn').textContent = v ? '👑 Хозяин' : '🔑 Хозяин';
  $('#ownerLogout').hidden = !v;
  try { sessionStorage.setItem(LS_ADMIN, v ? '1' : ''); } catch (e) {}
  /* Обновляем видимые элементы под права */
  if (!$('#viewCatalog').hidden) renderCatalog();
  if (currentListId) $('#editFromViewBtn').hidden = !(isAdmin || myLists().includes(currentListId) || (getList(currentListId) || {}).pin);
}

function openOwnerModal() {
  $('#ownerPass').value = '';
  $('#ownerModal').hidden = false;
  $('#ownerPass').focus();
}
$('#ownerLogin').addEventListener('click', () => {
  if ($('#ownerPass').value === OWNER_PASSWORD) {
    setAdmin(true);
    closeModal($('#ownerModal'));
    toast('Режим хозяина включён 👑 доступны удаление, правки и снятие брони');
  } else {
    toast('Неверный пароль ⛔');
  }
});
$('#ownerPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#ownerLogin').click(); });
$('#ownerLogout').addEventListener('click', () => { setAdmin(false); closeModal($('#ownerModal')); toast('Вы вышли из режима хозяина'); });
$('#ownerModalX').addEventListener('click', () => closeModal($('#ownerModal')));

/* ================================================================
   11. ТЕМЫ, ССЫЛКИ, TOAST, АВТОНАПСТРОЕНИЕ, INIT
   ================================================================ */

const THEME_LABELS = {
  'matcha': '🍵🍓 Matcha Strawberry', 'extra-matcha': '🌿 Extra Matcha',
  'strawberry-party': '🍓 Strawberry Party', 'newyear': '🎄 Новогодняя уютная',
  'neuro-glass': '🔮 Нейро-стекло', 'scrapbook': '🎀 Нежный коллаж',
  'comic': '💥 Комикс', 'pop': '🌈 Поп-арт', 'swamp': '🐸 Болотное фэнтези',
};
function themeLabel(t) { return THEME_LABELS[t] || THEME_LABELS.matcha; }
function applyTheme(t) {
  document.body.dataset.theme = THEME_LABELS[t] ? t : 'matcha';
  /* Сохраняем выбор темы в данные вишлиста (если открыт) */
  const l = getList(currentListId);
  if (l && l.theme !== document.body.dataset.theme) {
    l.theme = document.body.dataset.theme;
    l.updatedAt = new Date().toISOString();
    pushBase();
  }
}
$('#themeSelect').addEventListener('change', (e) => applyTheme(e.target.value));

/* ---------- Копирование ссылки ---------- */
function shareURL() {
  const u = new URL(location.href);
  if (dbBlobId) u.searchParams.set('db', dbBlobId);
  if (currentListId) u.searchParams.set('list', currentListId);
  u.searchParams.set('v', 'current');
  return u.toString();
}
async function copyShareLink(auto = false) {
  const url = shareURL();
  try {
    await navigator.clipboard.writeText(url);
    toast('Ссылка скопирована — отправляйте друзьям! 🔗');
  } catch (e) {
    /* Фолбэк для file:// и старых браузеров */
    const ta = document.createElement('textarea');
    ta.value = url; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Ссылка скопирована 🔗'); }
    catch (e2) { prompt('Скопируйте ссылку вручную:', url); }
    ta.remove();
  }
  if (auto) toast('Ваша уникальная ссылка: ' + url, 6000);
}
$('#copyLinkBtn').addEventListener('click', () => copyShareLink());
$('#editFromViewBtn').addEventListener('click', () => { if (currentListId) startEditing(currentListId); });

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(msg, ms = 3200) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------- Автообновление данных с сервера ---------- */
setInterval(async () => {
  if (document.hidden) return;
  await syncBase({ silent: true });
  if (!$('#viewCatalog').hidden) renderCatalog();
  const l = getList(currentListId);
  if (l && !$('#viewCurrent').hidden) { await loadBooks(l); renderGifts(); }
}, REFRESH_MS);

/* ---------- ИНИЦИАЛИЗАЦИЯ ---------- */
(async function init() {
  loadLocal();
  setAdmin(sessionStorage.getItem(LS_ADMIN) === '1');
  resetBuilder();

  await syncBase();

  /* Ссылка вида ?db=...&list=... открывает конкретный вишлист */
  const params = new URLSearchParams(location.search);
  const listParam = params.get('list');
  const first = Object.values(DB.lists).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))[0];

  if (listParam && getList(listParam)) {
    await openWishlist(listParam, { push: false });
  } else if (first) {
    await openWishlist(first.id, { push: false });
  } else {
    showView('create');
  }
})();
