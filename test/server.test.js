import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../server.js';
import { openMemoryDb } from '../lib/db.js';
import { buildNotifier } from '../lib/notify.js';
import { zalandoPage, bijenkorfPage, dressElsewherePage, sandroElsewherePage, noProductPage } from './fixtures/pages.js';

// Stand-in shop: serves fixture pages whose price we can change between checks.
const shop = { price: '179.99', outOfStock: [], otherPrice: '169.99', otherOutOfStock: [] };
const shopServer = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  if (req.url.startsWith('/dress')) return res.end(zalandoPage({ price: shop.price, outOfStock: shop.outOfStock }));
  if (req.url.startsWith('/other-dress')) return res.end(dressElsewherePage({ price: shop.otherPrice, outOfStock: shop.otherOutOfStock }));
  if (req.url.startsWith('/nogtin-dress')) return res.end(dressElsewherePage({ gtins: false }));
  if (req.url.startsWith('/other-sandro')) return res.end(sandroElsewherePage());
  if (req.url.startsWith('/sandro')) return res.end(bijenkorfPage({ price: 265 }));
  if (req.url.startsWith('/missing')) { res.statusCode = 404; return res.end('no'); }
  res.end(noProductPage);
});
// Stand-in ntfy: records every push it receives.
const pushes = [];
const ntfyServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => { const j = JSON.parse(body); pushes.push({ topic: j.topic, title: j.title, click: j.click, body: j.message }); res.end('{}'); });
});

let base, shopBase, cookie, appServer;
const env = { APP_PASSWORD: 'test-password-only', COOKIE_SECURE: 'false', TRUSTED_PROXY_HOPS: '0' };

before(async () => {
  await new Promise((r) => shopServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => ntfyServer.listen(0, '127.0.0.1', r));
  shopBase = `http://127.0.0.1:${shopServer.address().port}`;
  const notifier = buildNotifier({ NTFY_URL: `http://127.0.0.1:${ntfyServer.address().port}/dorina` });
  const { server } = appServer = createApp(env, { db: openMemoryDb(), notifier, fetchOpts: { allowHosts: ['127.0.0.1'] }, log: { warn() {}, error() {}, info() {} } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => { appServer.server.close(); shopServer.close(); ntfyServer.close(); });

const call = async (path, { method = 'GET', body, headers = {}, auth = true } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-requested-with': 'tracker', ...(auth && cookie ? { cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => null), headers: res.headers };
};

test('API needs a session; wrong password is refused', async () => {
  assert.equal((await call('/api/items')).status, 401);
  const bad = await call('/api/login', { method: 'POST', body: { password: 'nope' } });
  assert.equal(bad.status, 401);
  const ok = await call('/api/login', { method: 'POST', body: { password: env.APP_PASSWORD } });
  assert.equal(ok.status, 200);
  cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.match(ok.headers.get('set-cookie'), /HttpOnly/);
  assert.equal((await call('/api/items')).status, 200);
});

test('state-changing calls without the custom header are refused (CSRF)', async () => {
  const r = await fetch(base + '/api/items', { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: '{}' });
  assert.equal(r.status, 403);
});

test('adding an item reads the page, stores the reference price, refuses nonsense', async () => {
  const r = await call('/api/items', { method: 'POST', body: { url: `${shopBase}/dress.html`, size: '36', targetPrice: '120' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.item.name, 'Cocktailjurk - green');
  assert.equal(r.data.item.size, '36');
  assert.equal(r.data.item.referencePrice, 179.99);
  assert.equal(r.data.item.lastPrice, 179.99);
  assert.equal(r.data.item.shop, '127.0.0.1');

  const noRule = await call('/api/items', { method: 'POST', body: { url: `${shopBase}/dress.html` } });
  assert.equal(noRule.status, 400);
  const noProduct = await call('/api/items', { method: 'POST', body: { url: `${shopBase}/home`, targetPrice: 1 } });
  assert.equal(noProduct.status, 422);
  const badSize = await call('/api/items', { method: 'POST', body: { url: `${shopBase}/dress.html`, size: '50', targetPrice: 1 } });
  assert.equal(badSize.status, 422);
  assert.deepEqual(badSize.data.sizes, ['34', '36', '38']);
  const privateUrl = await call('/api/items', { method: 'POST', body: { url: 'http://10.0.0.1/x', targetPrice: 1 } });
  assert.equal(privateUrl.status, 400);
});

test('a check alerts once when the price drops, re-arms when it rises, ignores sold-out sizes', async () => {
  const { data } = await call('/api/items');
  const id = data.items[0].id;

  shop.price = '125.00';
  let r = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(r.data.result.hit, false, 'above target: no alert');
  assert.equal(pushes.length, 0);

  shop.price = '119.95';
  r = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(r.data.result.hit, true);
  assert.equal(r.data.result.alerted, true);
  assert.equal(pushes.length, 1);
  assert.match(pushes[0].title, /Cocktailjurk.*\(36\).*119\.95/);
  assert.equal(pushes[0].click, `${shopBase}/dress.html`);
  assert.equal(pushes[0].topic, 'dorina');
  assert.match(pushes[0].body, /at or below/);

  r = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(r.data.result.alerted, false, 'same price again: no second alert');
  assert.equal(pushes.length, 1);

  shop.price = '150.00';
  await call(`/api/items/${id}/check`, { method: 'POST' });
  shop.price = '110.00';
  r = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(r.data.result.alerted, true, 'after a rise the alert is armed again');
  assert.equal(pushes.length, 2);

  shop.price = '99.00';
  shop.outOfStock = ['36'];
  await call(`/api/items/${id}/check`, { method: 'POST' });
  r = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(r.data.result.hit, false, 'sold out in the watched size');
  assert.equal(r.data.item.lastAvailable, false);
  shop.outOfStock = [];

  const h = await call(`/api/items/${id}/history`);
  assert.ok(h.data.history.length >= 6);
});

test('minimum discount rule works end to end', async () => {
  shop.price = '179.99';
  const r = await call('/api/items', { method: 'POST', body: { url: `${shopBase}/dress.html`, size: '34', minDiscount: '30' } });
  assert.equal(r.status, 201);
  const id = r.data.item.id;
  shop.price = '130.00';
  let c = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(c.data.result.hit, false, '27.8% is not enough');
  shop.price = '125.00';
  c = await call(`/api/items/${id}/check`, { method: 'POST' });
  assert.equal(c.data.result.hit, true, '30.6% off');
  await call(`/api/items/${id}`, { method: 'DELETE' });
});

test('editing a target uses optimistic locking', async () => {
  const { data } = await call('/api/items');
  const it = data.items[0];
  const ok = await call(`/api/items/${it.id}`, { method: 'PATCH', body: { targetPrice: '100', version: it.version } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.item.targetPrice, 100);
  assert.equal(ok.data.item.version, it.version + 1);
  const stale = await call(`/api/items/${it.id}`, { method: 'PATCH', body: { targetPrice: '90', version: it.version } });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.item.targetPrice, 100);
});

test('a failing shop is recorded, not fatal; check-all reports counts', async () => {
  const r = await call('/api/items', { method: 'POST', body: { url: `${shopBase}/sandro`, targetPrice: '200' } });
  assert.equal(r.status, 201);
  assert.equal(r.data.item.size, '42');
  // Simulate the page disappearing: point the stand-in at a 404.
  shopServer.removeAllListeners('request');
  shopServer.on('request', (req, res) => { res.statusCode = 404; res.end('gone'); });
  const all = await call('/api/check', { method: 'POST' });
  assert.equal(all.status, 200);
  assert.equal(all.data.errors, all.data.checked);
  const { data } = await call('/api/items');
  assert.match(data.items.find((i) => i.size === '42').lastError, /HTTP 404/);
});

test('logout ends the session', async () => {
  const r = await call('/api/logout', { method: 'POST' });
  assert.equal(r.status, 200);
  assert.equal((await call('/api/items')).status, 401);
});

test('scripts and styles are revalidated on every load, so an update never leaves an old script next to a new page', async () => {
  for (const f of ['/app.js', '/style.css', '/lib/alert-rules.js', '/sw.js']) {
    const r = await fetch(base + f);
    assert.equal(r.status, 200, f);
    assert.equal(r.headers.get('cache-control'), 'no-cache', f);
    const etag = r.headers.get('etag');
    assert.ok(etag, f);
    const again = await fetch(base + f, { headers: { 'if-none-match': etag } });
    assert.equal(again.status, 304, f);
    assert.equal((await again.text()).length, 0);
    const stale = await fetch(base + f, { headers: { 'if-none-match': '"old"' } });
    assert.equal(stale.status, 200, f);
  }
  assert.equal((await fetch(base + '/')).headers.get('cache-control'), 'no-store');
});

test('a fault on the server tells a signed-in user what failed, and a stranger nothing', async () => {
  const db = openMemoryDb();
  const real = db.listItems;
  const { server } = createApp(env, { db, notifier: buildNotifier({}), fetchOpts: { allowHosts: ['127.0.0.1'] }, log: { warn() {}, error() {}, info() {} } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${server.address().port}`;
  try {
    const login = await fetch(at + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: env.APP_PASSWORD }) });
    const c = login.headers.get('set-cookie').split(';')[0];
    db.listItems = () => { throw new TypeError('boom in the list'); };
    const res = await fetch(at + '/api/items', { headers: { cookie: c } });
    const j = await res.json();
    assert.equal(res.status, 500, j.error);
    assert.match(j.error, /Something went wrong on the server: boom in the list/);
    db.getSession = () => { throw new Error('secret detail'); };
    const anon = await fetch(at + '/api/items', { headers: { cookie: c } });
    assert.equal(anon.status, 500);
    assert.equal((await anon.json()).error, 'Something went wrong');
  } finally {
    db.listItems = real;
    server.close();
  }
});

test('a shop that refuses or cannot be reached is named in the message', async () => {
  // By now the stand-in shop answers 404 to everything and the earlier session is logged out.
  const ok = await call('/api/login', { method: 'POST', body: { password: env.APP_PASSWORD } });
  cookie = ok.headers.get('set-cookie').split(';')[0];
  const gone = await call('/api/lookup', { method: 'POST', body: { url: `${shopBase}/missing` } });
  assert.equal(gone.status, 502);
  assert.equal(gone.data.error, 'Shop answered HTTP 404');
  const item = (await call('/api/items')).data.items[0];
  const other = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: `${shopBase}/missing` } });
  assert.equal(other.status, 502);
  assert.equal(other.data.error, 'Shop answered HTTP 404');
  const dead = await call('/api/lookup', { method: 'POST', body: { url: 'http://127.0.0.1:1/dress' } });
  assert.equal(dead.status, 502);
  assert.match(dead.data.error, /Could not reach the shop/);
});
