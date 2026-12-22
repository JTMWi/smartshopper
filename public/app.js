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
    $('.checked', li).textContent = `Checked ${timeAgo(it.lastCheckedAt)}${it.lastError ? ': ' + it.lastError : ''}`;
    $('.open', li).href = it.url;
    const form = $('.edit', li);
    form.targetPrice.value = it.targetPrice ?? '';
    form.minDiscount.value = it.minDiscount ?? '';
    ul.append(li);
  }
}

async function load() {
  const { items: list } = await api('/api/items');
  items = list;
  render();
}

async function init() {
  const s = await api('/api/session');
  if (!s.loggedIn) return showLogin();
  showTracker();
  $('#notifier-hint').hidden = s.notifiers.length > 0;
  await load();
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

async function lookup() {
  const url = $('#url').value.trim();
  if (!url) return;
  msg('#add-msg', 'Looking up…');
  $('#preview').hidden = true;
  try {
    const { product, variant } = await api('/api/lookup', { method: 'POST', body: { url, size: $('#size').value.trim() || null } });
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
  } catch (e) {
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

$('#add-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const f = ev.target;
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
  const li = btn.closest('li');
  const id = Number(li.dataset.id);
  const action = btn.dataset.action;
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
