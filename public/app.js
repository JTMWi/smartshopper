import { fmt, discountPercent, evaluate, parseRule } from '/lib/alert-rules.js';

const $ = (sel, root = document) => root.querySelector(sel);
const api = async (path, opts = {}) => {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: { 'content-type': 'application/json', 'x-requested-with': 'tracker' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/api/login') {
    showLogin();
    throw new Error('Please sign in');
  }
  if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { data });
  return data;
};

let items = [];

function showLogin() {
  $('#login').hidden = false;
  $('#tracker').hidden = true;
  $('#logout').hidden = true;
  $('#password').focus();
}

function showTracker() {
  $('#login').hidden = true;
  $('#tracker').hidden = false;
  $('#logout').hidden = false;
}

function msg(id, text, kind = '') {
  const el = $(id);
  el.textContent = text;
  el.className = `msg ${kind}`;
}

function timeAgo(ts) {
  if (!ts) return 'never checked';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function render() {
  const ul = $('#items');
  ul.replaceChildren();
  $('#empty').hidden = items.length > 0;
  $('#count').textContent = items.length ? `${items.length} item${items.length === 1 ? '' : 's'} watched` : '';
  const tpl = $('#item-tpl');
  for (const it of items) {
    const li = tpl.content.firstElementChild.cloneNode(true);
    li.dataset.id = it.id;
    const img = $('.thumb', li);
    if (it.image) img.src = it.image; else img.remove();
    $('.brand', li).textContent = it.brand || '';
    $('.name', li).textContent = it.name;
    $('.shop', li).textContent = it.shop;
    $('.size', li).textContent = it.size ? `size ${it.size}` : 'cheapest size';
    $('.now', li).textContent = it.lastPrice != null ? fmt(it.lastPrice, it.currency) : '–';
    const targets = [];
    if (it.targetPrice != null) targets.push(`≤ ${fmt(it.targetPrice, it.currency)}`);
    if (it.minDiscount != null) targets.push(`≥ ${it.minDiscount}% off ${fmt(it.referencePrice, it.currency)}`);
    $('.target', li).textContent = targets.length ? `target ${targets.join(' or ')}` : '';
    const verdict = evaluate({ targetPrice: it.targetPrice, minDiscount: it.minDiscount, referencePrice: it.referencePrice }, { price: it.lastPrice, available: it.lastAvailable !== false });
    const st = $('.status', li);
    if (it.lastError) { st.textContent = 'check failed'; st.className = 'status bad'; }
    else if (it.lastAvailable === false) { st.textContent = 'sold out'; st.className = 'status muted'; }
    else if (verdict.hit) { st.textContent = it.alertedAt ? 'alerted' : 'at target'; st.className = 'status good'; }
    else { const d = discountPercent(it.referencePrice, it.lastPrice); st.textContent = d > 0 ? `${d}% off` : 'watching'; st.className = 'status'; }
    renderOffers(li, it);
    $('.checked', li).textContent = `Checked ${timeAgo(it.lastCheckedAt)}${it.lastError ? ': ' + it.lastError : ''}`;
    $('.open', li).href = it.url;
    const form = $('.edit', li);
    form.targetPrice.value = it.targetPrice ?? '';
    form.minDiscount.value = it.minDiscount ?? '';
    ul.append(li);
  }
}

function renderOffers(li, it) {
  const ul = $('.offers', li);
  ul.replaceChildren();
  ul.hidden = it.offers.length < 2;
  if (it.offers.length < 2) return;
  for (const o of it.offers) {
    const row = document.createElement('li');
    row.dataset.offerId = o.id;
    const add = (cls, text) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; row.append(e); return e; };
    add('o-shop', o.shop);
    add('o-price', o.lastPrice != null ? fmt(o.lastPrice, it.currency) : '–');
    if (o.size) add('o-note', `size ${o.size}`);
    if (o.lastError) add('o-note bad', 'check failed');
    else if (o.lastAvailable === false) add('o-note', 'sold out');
    else if (o.id === it.bestOfferId) add('o-note good', 'cheapest');
    const v = evaluate({ targetPrice: it.targetPrice, minDiscount: it.minDiscount, referencePrice: it.referencePrice }, { price: o.lastPrice, available: o.lastAvailable !== false });
    if (v.hit && !o.lastError) add('o-note good', 'at target');
    const links = document.createElement('span');
    links.className = 'o-links';
    const a = document.createElement('a');
    a.href = o.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Open';
    a.setAttribute('aria-label', `Open ${o.shop}`);
    const rm = document.createElement('button');
    rm.type = 'button'; rm.className = 'link danger'; rm.dataset.action = 'remove-shop'; rm.dataset.offerId = o.id; rm.textContent = 'Remove';
    rm.setAttribute('aria-label', `Remove ${o.shop}`);
    links.append(a, rm);
    row.append(links);
    ul.append(row);
  }
}

const LEVEL_TEXT = {
  certain: 'Same item: the barcode matches.',
  likely: 'Looks like the same item.',
  possible: 'Might be the same item. Please check the details.',
  unlikely: 'This does not look like the same item.',
};

function fillAttach() {
  const sel = $('#attach');
  const keep = sel.value;
  sel.replaceChildren(new Option('A new item', ''), ...items.map((it) => new Option(`Another shop for: ${it.brand ? it.brand + ' ' : ''}${it.name}${it.size ? ' (' + it.size + ')' : ''}`, String(it.id))));
  sel.value = items.some((it) => String(it.id) === keep) ? keep : '';
  $('#attach-row').hidden = items.length === 0;
  syncMode();
}

let matchedFor = null;
const attachId = () => Number($('#attach').value) || null;
const formKey = () => `${attachId()}|${$('#url').value.trim()}|${$('#size').value.trim()}`;

async function showFinder() {
  const id = attachId();
  const box = $('#finder');
  const ul = $('#finder-links');
  const cl = $('#finder-candidates');
  ul.replaceChildren();
  cl.replaceChildren();
  $('#finder-note').textContent = '';
  box.hidden = true;
  if (!id) return;
  try {
    const { links, candidates = [], note } = await api(`/api/items/${id}/offers/search`);
    if (attachId() !== id) return;
    $('#finder-note').textContent = note || (candidates.length ? '' : 'Nothing found automatically.');
    for (const c of candidates) {
      const li = document.createElement('li');
      if (c.image) { const img = document.createElement('img'); img.src = c.image; img.alt = ''; li.append(img); }
      const t = document.createElement('div');
      t.className = 'c-text';
      const title = document.createElement('div');
      title.textContent = `${c.brand ? c.brand + ' ' : ''}${c.name}`;
      const sub = document.createElement('div');
      sub.className = 'c-sub';
      sub.textContent = `${c.shop}${c.color ? ' · ' + c.color : ''} · ${c.match.level === 'certain' ? 'same barcode' : c.match.level + ' match'}`;
      t.append(title, sub);
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'secondary';
      b.textContent = 'Check this one';
      b.setAttribute('aria-label', `Check ${c.brand ? c.brand + ' ' : ''}${c.name} at ${c.shop}`);
      b.addEventListener('click', () => { $('#url').value = c.url; matchedFor = null; syncMode(); lookup(); });
      li.append(t, b);
      cl.append(li);
    }
    $('#finder-how').textContent = bv.on
      ? 'Or search a shop here in the app, open the right product and tap Import:'
      : 'Or find it yourself at another shop, then share that product link back to SmartShopper:';
    for (const l of links) {
      const li = document.createElement('li');
      if (bv.on) {
        // With the in-app browser the search opens here, and Import sends the product straight to this item.
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'secondary';
        b.textContent = `Search ${l.name}`;
        b.title = `Searches for: ${l.query}`;
        b.addEventListener('click', () => bvSearchFor(id, l.url));
        li.append(b);
      } else {
        const a = document.createElement('a');
        a.href = l.url; a.target = '_blank'; a.rel = 'noopener';
        a.textContent = `Search ${l.name}`;
        a.title = `Searches for: ${l.query}`;
        li.append(a);
      }
      ul.append(li);
    }
    box.hidden = !links.length && !candidates.length && !note;
  } catch {
    // The links are a convenience; pasting a link still works.
  }
}

/** A link that looks like something already tracked: one tap to add it there as another shop. */
function showSimilar(list) {
  const box = $('#similar');
  box.replaceChildren();
  box.hidden = list.length === 0;
  if (!list.length) return;
  const p = document.createElement('p');
  p.textContent = list[0].match.level === 'certain' || list[0].match.level === 'likely' ? 'You may already track this item' : 'This might be an item you already track';
  const ul = document.createElement('ul');
  for (const s of list) {
    const li = document.createElement('li');
    const t = document.createElement('span');
    t.textContent = `${s.brand ? s.brand + ' ' : ''}${s.name}${s.size ? ' (' + s.size + ')' : ''} · ${s.match.level === 'certain' ? 'same barcode' : s.match.level + ' match'}`;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'secondary'; b.textContent = 'Add as another shop';
    b.setAttribute('aria-label', `Add as another shop for ${s.brand ? s.brand + ' ' : ''}${s.name}`);
    b.addEventListener('click', () => { $('#attach').value = String(s.itemId); matchedFor = null; showSimilar([]); syncMode(); showFinder(); lookup(); });
    li.append(t, b);
    ul.append(li);
  }
  box.append(p, ul);
}

function syncMode() {
  const attaching = attachId() !== null;
  $('#target-row').hidden = attaching;
  $('#submit-add').textContent = attaching ? 'Yes, this is the same item: add this shop' : 'Start watching';
  $('#submit-add').disabled = attaching && matchedFor !== formKey();
  if (!attaching || matchedFor !== formKey()) $('#match').hidden = true;
}

function showMatch(match) {
  const box = $('#match');
  box.replaceChildren();
  box.className = `match ${match.level}`;
  const h = document.createElement('strong');
  h.textContent = LEVEL_TEXT[match.level];
  box.append(h);
  const ul = document.createElement('ul');
  for (const t of [...match.same, ...match.differ]) { const li = document.createElement('li'); li.textContent = t; ul.append(li); }
  box.append(ul);
  box.hidden = false;
}

async function load() {
  const { items: list } = await api('/api/items');
  items = list;
  render();
  fillAttach();
}

async function init() {
  const s = await api('/api/session');
  if (!s.loggedIn) return showLogin();
  showTracker();
  $('#notifier-hint').hidden = s.notifiers.length > 0;
  await load();
  initPush().catch(() => {});
  bv.on = !!s.browser;
  if (s.browser) initBrowser().catch(() => {});
  // Opened through the share sheet or an iOS Shortcut: /add?url=…
  const params = new URLSearchParams(location.search);
  const shared = params.get('url') || params.get('text') || '';
  const link = shared.match(/https?:\/\/\S+/)?.[0];
  if (link) {
    $('#add').open = true;
    $('#url').value = link;
    history.replaceState(null, '', '/');
    lookup();
  }
}

// "Paste link": the clipboard may only be read inside a tap, and iOS asks to confirm.
$('#paste').addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    const link = text.match(/https?:\/\/\S+/)?.[0];
    if (!link) return msg('#add-msg', 'The clipboard has no link. Copy the product link in the shop app first.', 'bad');
    $('#url').value = link;
    matchedFor = null;
    syncMode();
    await lookup();
  } catch {
    msg('#add-msg', 'Could not read the clipboard. Paste the link into the field instead.', 'bad');
  }
});

// ---- Web Push (Home Screen app on iPhone, any push-capable browser elsewhere) ----
const isIos = /iPhone|iPad/.test(navigator.userAgent);
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const urlBase64ToUint8Array = (b64) => {
  const raw = atob((b64 + '='.repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};

async function initPush() {
  const box = $('#push');
  const text = $('#push-text');
  const btn = $('#push-toggle');
  const key = await api('/api/push/key').catch(() => null);
  if (!key?.enabled) return;
  box.hidden = false;
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    btn.hidden = true;
    text.textContent = isIos && !standalone ? 'On iPhone, add SmartShopper to the Home Screen first (Share, then Add to Home Screen), then open it from there.' : 'This browser cannot receive push alerts.';
    return;
  }
  const reg = await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  const paint = (on) => {
    btn.textContent = on ? 'Turn off alerts' : 'Turn on alerts';
    text.textContent = on ? 'This phone gets an alert when a price reaches your target.' : 'Get an alert on this phone when a price reaches your target.';
    btn.dataset.on = on ? '1' : '0';
  };
  paint(!!existing);
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
        await sub.unsubscribe();
        paint(false);
      } else {
        // The permission prompt must come from this tap.
        if ((await Notification.requestPermission()) !== 'granted') { text.textContent = 'Notifications are blocked. Allow them for SmartShopper in the phone settings.'; return; }
        const made = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key.publicKey) });
        await api('/api/push/subscribe', { method: 'POST', body: { subscription: made.toJSON() } });
        await api('/api/push/test', { method: 'POST' }).catch(() => {});
        paint(true);
      }
    } catch (e) {
      text.textContent = `Could not change alerts: ${e.message}`;
    } finally {
      btn.disabled = false;
    }
  });
}

// ---- In-app browser: a picture of a Chrome on the server, steered from here ----
const bv = { viewport: { width: 390, height: 760 }, open: false, timer: null, busy: false, on: false, target: Number(sessionStorage.getItem('bvTarget')) || null };

const itemLabel = (it) => `${it.brand ? it.brand + ' ' : ''}${it.name}${it.size ? ' (' + it.size + ')' : ''}`;
/** The tracked item the browser is searching another shop for, if it still exists. */
const bvTargetItem = () => items.find((it) => it.id === bv.target) || null;

function bvSetTarget(id) {
  bv.target = id || null;
  if (bv.target) sessionStorage.setItem('bvTarget', String(bv.target));
  else sessionStorage.removeItem('bvTarget');
  bvShowTarget();
}

function bvShowTarget() {
  const it = bvTargetItem();
  $('#bv-target').hidden = !it;
  $('#bv-target-name').textContent = it ? itemLabel(it) : '';
  $('#bv-use').textContent = it ? `Import into: ${itemLabel(it)}` : 'Use this page';
}

/** A search button of a tracked item: open that shop's search here and remember which item it is for. */
async function bvSearchFor(id, url) {
  bvSetTarget(id);
  await bvOpen(url);
  $('#browse').scrollIntoView({ block: 'start' });
}

function bvPaint(state) {
  bv.open = !!state?.open;
  $('#bv-view').hidden = !bv.open;
  bvShowTarget();
  if (!bv.open) { clearTimeout(bv.timer); bv.looping = false; return; }
  bvShowState(state);
  bvHot();
}

function bvShowState(state) {
  bv.url = state.url;
  bv.stateAt = Date.now();
  $('#bv-where').textContent = `${state.title || ''} · ${state.url}`;
  if (state.blocked) msg('#bv-msg', state.blocked, 'bad');
}

// The picture follows the page: several times a second for a while after every action
// (pages keep loading), then slowly while nothing happens.
function bvHot(ms = 8000) {
  bv.hotUntil = Date.now() + ms;
  clearTimeout(bv.timer);
  if (!bv.looping) { bv.looping = true; bvTick(); } else if (!bv.ticking) bvTick();
}

async function bvTick() {
  if (!bv.open) { bv.looping = false; return; }
  bv.ticking = true;
  const visible = !document.hidden && $('#browse').open;
  const hot = Date.now() < bv.hotUntil;
  try {
    if (visible) {
      await bvShot();
      if (!bv.busy && Date.now() - (bv.stateAt || 0) > (hot ? 700 : 2000)) {
        const { state } = await api('/api/browser/state');
        if (!state.open) { bv.ticking = false; return bvPaint(state); }
        bvShowState(state);
      }
    }
  } catch { /* the next tick tries again */ }
  bv.ticking = false;
  if (!bv.open) { bv.looping = false; return; }
  bv.timer = setTimeout(bvTick, !visible ? 1000 : Date.now() < bv.hotUntil ? 120 : 2000);
}

/** Loads the next picture; resolves when it is on screen, so pictures never pile up. */
function bvShot() {
  return new Promise((resolve) => {
    const img = $('#bv-shot');
    const done = () => { clearTimeout(t); img.removeEventListener('load', done); img.removeEventListener('error', done); resolve(); };
    const t = setTimeout(done, 5000);
    img.addEventListener('load', done);
    img.addEventListener('error', done);
    img.src = `/api/browser/shot?t=${Date.now()}`;
  });
}

// Scrolling arrives in bursts (a wheel, a moving finger): send it as one step every 80 ms, not one request per event.
function bvScroll(dy) {
  bv.scrollBy = (bv.scrollBy || 0) + dy;
  if (bv.scrollTimer) return;
  bv.scrollTimer = setTimeout(() => {
    const d = bv.scrollBy;
    bv.scrollBy = 0;
    bv.scrollTimer = null;
    if (d) bvSend({ type: 'scroll', dy: d });
  }, 80);
}

// Actions run one after the other, in the order they were made.
function bvSend(ev) {
  bv.queue = (bv.queue || Promise.resolve()).then(() => bvDo(ev));
  return bv.queue;
}

async function bvDo(ev) {
  bv.busy = true;
  try {
    const { state } = await api('/api/browser/input', { method: 'POST', body: ev });
    if (!state.blocked) msg('#bv-msg', '');
    if (state.open) { bvShowState(state); bvHot(); } else bvPaint(state);
  } catch (e) {
    msg('#bv-msg', e.message, 'bad');
  } finally {
    bv.busy = false;
  }
}

async function initBrowser() {
  const { shops, viewport, state } = await api('/api/browser/shops');
  bv.viewport = viewport;
  $('#browse').hidden = false;
  const box = $('#bv-shops');
  box.replaceChildren(...shops.map((s) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'secondary'; b.textContent = s.name; b.dataset.url = s.url;
    return b;
  }));
  box.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) bvOpen(b.dataset.url); });
  bvPaint(state);

  const img = $('#bv-shot');
  let down = null;
  const point = (e) => { const r = img.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * bv.viewport.width, y: ((e.clientY - r.top) / r.height) * bv.viewport.height, scale: bv.viewport.height / r.height }; };
  img.addEventListener('pointerdown', (e) => { down = { ...point(e), cy: e.clientY, last: e.clientY, moved: false }; img.setPointerCapture?.(e.pointerId); });
  // A moving finger scrolls the page while it moves, the way it would on the phone; a tap clicks.
  img.addEventListener('pointermove', (e) => {
    if (!down) return;
    if (!down.moved && Math.abs(e.clientY - down.cy) <= 12) return;
    down.moved = true;
    bvScroll(-(e.clientY - down.last) * down.scale * 2);
    down.last = e.clientY;
  });
  img.addEventListener('pointerup', (e) => {
    if (!down) return;
    const start = down;
    down = null;
    if (start.moved) bvScroll(-(e.clientY - start.last) * start.scale * 2);
    else if (Math.abs(e.clientY - start.cy) > 12) bvScroll(-(e.clientY - start.cy) * start.scale * 2);
    else bvSend({ type: 'click', x: start.x, y: start.y });
  });
  img.addEventListener('pointercancel', () => { down = null; });
  img.addEventListener('wheel', (e) => { e.preventDefault(); bvScroll(e.deltaY); }, { passive: false });
  $('#bv-view').addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-bv]')?.dataset.bv;
    if (a === 'back') bvSend({ type: 'back' });
    if (a === 'up') bvSend({ type: 'scroll', dy: -600 });
    if (a === 'down') bvSend({ type: 'scroll', dy: 600 });
    if (a === 'close') { await api('/api/browser/close', { method: 'POST' }).catch(() => {}); bvSetTarget(null); bvPaint({ open: false }); }
    if (a === 'forget') bvSetTarget(null);
  });
  $('#bv-type').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const t = $('#bv-text').value;
    if (t) await bvSend({ type: 'type', text: t });
    await bvSend({ type: 'key', key: 'Enter' });
    $('#bv-text').value = '';
  });
  // The product on screen goes into the normal form: track it, or add it to an item already tracked.
  $('#bv-use').addEventListener('click', async () => {
    const { state: now } = await api('/api/browser/state');
    if (!now.open) return;
    $('#add').open = true;
    $('#url').value = now.url;
    // Opened from an item's search button: the page goes to that item, compared and confirmed as usual.
    const target = bvTargetItem();
    if (target) { $('#attach').value = String(target.id); $('#size').value = ''; showFinder(); }
    matchedFor = null;
    syncMode();
    $('#add').scrollIntoView({ block: 'start' });
    await lookup();
  });
}

async function bvOpen(url) {
  msg('#bv-msg', 'Opening…');
  try {
    const { state } = await api('/api/browser/open', { method: 'POST', body: { url } });
    msg('#bv-msg', '');
    $('#browse').open = true;
    bvPaint(state);
  } catch (e) {
    msg('#bv-msg', e.message, 'bad');
    $('#bv-view').hidden = false;
  }
}

async function lookup() {
  const url = $('#url').value.trim();
  if (!url) return;
  msg('#add-msg', 'Looking up…');
  $('#preview').hidden = true;
  $('#similar').hidden = true;
  try {
    const target = attachId();
    const { product, variant, match, duplicate, similar = [] } = await api(target ? `/api/items/${target}/offers/lookup` : '/api/lookup', { method: 'POST', body: { url, size: $('#size').value.trim() || null } });
    const pv = $('#preview');
    pv.replaceChildren();
    if (product.image) { const img = document.createElement('img'); img.src = product.image; img.alt = ''; pv.append(img); }
    const t = document.createElement('div');
    t.innerHTML = `<strong></strong><br><span class="hint"></span>`;
    t.querySelector('strong').textContent = `${product.brand ? product.brand + ' ' : ''}${product.name}`;
    const avail = product.variants.filter((v) => v.available).length;
    t.querySelector('span').textContent = `${variant ? 'Now ' + fmt(variant.price, variant.currency) + (variant.size ? ' in size ' + variant.size : '') : 'Pick a size'} · ${avail} of ${product.variants.length} sizes in stock`;
    pv.append(t);
    pv.hidden = false;
    $('#sizes').replaceChildren(...product.variants.filter((v) => v.size).map((v) => { const o = document.createElement('option'); o.value = v.size; o.label = v.available ? `${v.size} – ${fmt(v.price, v.currency)}` : `${v.size} – sold out`; return o; }));
    msg('#add-msg', '');
    showSimilar(target ? [] : similar);
    if (target && match) {
      matchedFor = duplicate ? null : formKey();
      showMatch(match);
      if (duplicate) msg('#add-msg', 'This link is already watched for this item.', 'bad');
    }
    syncMode();
  } catch (e) {
    matchedFor = null;
    syncMode();
    msg('#add-msg', e.message, 'bad');
  }
}

$('#login-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  msg('#login-msg', '');
  try {
    await api('/api/login', { method: 'POST', body: { password: $('#password').value } });
    $('#password').value = '';
    const s = await api('/api/session');
    if (!s.loggedIn) {
      return msg('#login-msg', `Password accepted, but the browser did not keep the session cookie. ${location.protocol === 'http:' ? 'On plain http, COOKIE_SECURE must be false in .env.' : 'Check that cookies are allowed for this site.'}`, 'bad');
    }
    await init();
  } catch (e) {
    msg('#login-msg', e.message, 'bad');
  }
});

$('#logout').addEventListener('click', async () => {
  await api('/api/logout', { method: 'POST' }).catch(() => {});
  showLogin();
});

$('#lookup').addEventListener('click', lookup);
$('#url').addEventListener('change', lookup);
$('#attach').addEventListener('change', () => { matchedFor = null; syncMode(); showFinder(); if ($('#url').value.trim()) lookup(); });
$('#size').addEventListener('input', () => { if (matchedFor && matchedFor !== formKey()) { matchedFor = null; syncMode(); } });
$('#url').addEventListener('input', () => { if (matchedFor && matchedFor !== formKey()) { matchedFor = null; syncMode(); } });

$('#add-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const target = attachId();
  if (target) {
    if (matchedFor !== formKey()) return lookup();
    msg('#add-msg', 'Saving…');
    try {
      await api(`/api/items/${target}/offers`, { method: 'POST', body: { url: f.url.value.trim(), size: f.size.value.trim() || null, confirmed: true } });
      f.reset();
      matchedFor = null;
      $('#preview').hidden = true;
      $('#add').open = false;
      msg('#add-msg', '');
      await load();
      msg('#list-msg', 'Shop added. It is checked together with the others.', 'good');
    } catch (e) {
      msg('#add-msg', e.message, 'bad');
    }
    return;
  }
  try {
    parseRule({ targetPrice: f.targetPrice.value, minDiscount: f.minDiscount.value });
  } catch (e) {
    return msg('#add-msg', e.message, 'bad');
  }
  msg('#add-msg', 'Saving…');
  try {
    await api('/api/items', { method: 'POST', body: { url: f.url.value.trim(), size: f.size.value.trim() || null, targetPrice: f.targetPrice.value, minDiscount: f.minDiscount.value } });
    f.reset();
    $('#preview').hidden = true;
    $('#add').open = false;
    msg('#add-msg', '');
    await load();
  } catch (e) {
    msg('#add-msg', e.message, 'bad');
  }
});

$('#check-all').addEventListener('click', async (ev) => {
  ev.target.disabled = true;
  msg('#list-msg', 'Checking every item…');
  try {
    const r = await api('/api/check', { method: 'POST' });
    msg('#list-msg', `Checked ${r.checked}, ${r.alerts} alert${r.alerts === 1 ? '' : 's'} sent${r.errors ? ', ' + r.errors + ' failed' : ''}.`, r.errors ? 'bad' : 'good');
    await load();
  } catch (e) {
    msg('#list-msg', e.message, 'bad');
  } finally {
    ev.target.disabled = false;
  }
});

// One listener for every item action (event delegation).
$('#items').addEventListener('click', async (ev) => {
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const li = btn.closest('li.item');
  const id = Number(li.dataset.id);
  const action = btn.dataset.action;
  if (action === 'add-shop') {
    $('#add').open = true;
    $('#attach').value = String(id);
    matchedFor = null;
    syncMode();
    showFinder();
    $('#url').focus();
    $('#add').scrollIntoView({ block: 'start' });
    return;
  }
  if (action === 'remove-shop') {
    if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Really remove?'; btn.removeAttribute('aria-label'); return; }
    await api(`/api/items/${id}/offers/${btn.dataset.offerId}`, { method: 'DELETE' }).catch((e) => msg('#list-msg', e.message, 'bad'));
    return load();
  }
  if (action === 'edit') { $('.edit', li).hidden = false; return; }
  if (action === 'cancel-edit') { $('.edit', li).hidden = true; return; }
  if (action === 'delete') {
    if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Really remove?'; return; }
    await api(`/api/items/${id}`, { method: 'DELETE' }).catch((e) => msg('#list-msg', e.message, 'bad'));
    return load();
  }
  if (action === 'check') {
    btn.disabled = true;
    try {
      const { result } = await api(`/api/items/${id}/check`, { method: 'POST' });
      msg('#list-msg', result.error ? `Check failed: ${result.error}` : result.alerted ? 'Target reached, alert sent.' : result.hit ? 'Target reached (already alerted).' : `Now ${fmt(result.price)}${result.available ? '' : ', sold out'}. ${result.reason}.`, result.error ? 'bad' : result.hit ? 'good' : '');
      await load();
    } catch (e) {
      msg('#list-msg', e.message, 'bad');
    }
  }
});

$('#items').addEventListener('submit', async (ev) => {
  if (!ev.target.classList.contains('edit')) return;
  ev.preventDefault();
  const li = ev.target.closest('li');
  const id = Number(li.dataset.id);
  const it = items.find((x) => x.id === id);
  try {
    await api(`/api/items/${id}`, { method: 'PATCH', body: { targetPrice: ev.target.targetPrice.value, minDiscount: ev.target.minDiscount.value, version: it.version } });
    await load();
  } catch (e) {
    msg('#list-msg', e.data?.item ? 'This item was changed elsewhere. Reloaded the latest version.' : e.message, 'bad');
    if (e.data?.item) await load();
  }
});

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
init().catch((e) => msg('#list-msg', e.message, 'bad'));
