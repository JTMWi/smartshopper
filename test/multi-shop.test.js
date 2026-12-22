import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { openDb, openMemoryDb, rankOffers, SCHEMA_VERSION } from '../lib/db.js';
import { checkItem, checkAll } from '../lib/checker.js';
import { createApp } from '../server.js';
import { buildNotifier } from '../lib/notify.js';
import { zalandoPage, dressElsewherePage, bijenkorfPage, sandroElsewherePage, aboutYouPage } from './fixtures/pages.js';

const quiet = { warn() {}, error() {}, info() {} };
const notifierSpy = () => { const sent = []; return { sent, targets: ['spy'], send: async (m) => { sent.push(m); return ['spy']; } }; };
const pageFetch = (pages) => async (url) => {
  const key = Object.keys(pages).find((k) => url.includes(k));
  if (!key) return new Response('nope', { status: 404 });
  return new Response(pages[key], { status: 200, headers: { 'content-type': 'text/html' } });
};
const fo = (pages) => ({ fetchImpl: pageFetch(pages), allowHosts: ['zalando.test', 'aboutyou.test', 'bijenkorf.test'] });

function twoShopItem(db, rule = { targetPrice: 150 }) {
  const id = db.insertItem({ url: 'https://zalando.test/dress', shop: 'zalando.test', name: 'Cocktailjurk - green', brand: 'Swing', color: 'green', size: '36', referencePrice: 179.99, lastPrice: 179.99, lastAvailable: true, gtin: '4064901341871', ...rule });
  db.addOffer(id, { url: 'https://aboutyou.test/dress', shop: 'aboutyou.test', size: '36', gtin: '4064901341871', lastPrice: 169.99, lastAvailable: true });
  return id;
}

test('an item with two shops shows the cheapest in-stock shop as its price', () => {
  const db = openMemoryDb();
  const it = db.getItem(twoShopItem(db));
  assert.equal(it.offers.length, 2);
  assert.equal(it.shop, 'aboutyou.test');
  assert.equal(it.lastPrice, 169.99);
  assert.equal(it.bestOfferId, it.offers[0].id);
});

test('rankOffers: in stock by price, then sold out, then unpriced', () => {
  const r = rankOffers([
    { id: 1, lastPrice: null, lastAvailable: null },
    { id: 2, lastPrice: 10, lastAvailable: false },
    { id: 3, lastPrice: 50, lastAvailable: true },
    { id: 4, lastPrice: 40, lastAvailable: true },
  ]);
  assert.deepEqual(r.map((o) => o.id), [4, 3, 2, 1]);
});

test('a sold-out cheaper shop does not become the headline price', () => {
  const db = openMemoryDb();
  const id = twoShopItem(db);
  const [a] = db.getItem(id).offers;
  db.recordOfferCheck(a.id, { price: 100, available: false });
  const it = db.getItem(id);
  assert.equal(it.lastPrice, 179.99);
  assert.equal(it.lastAvailable, true);
});

test('checking alerts for the shop that reaches the target, with its link, and only once', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  const id = twoShopItem(db, { targetPrice: 150 });
  const pages = { 'zalando.test': zalandoPage({ price: '179.99' }), 'aboutyou.test': dressElsewherePage({ price: '139.99' }) };
  let r = await checkItem(db, db.getItem(id), { notifier, fetchOpts: fo(pages), log: quiet });
  assert.equal(r.alerted, true);
  assert.equal(r.bestShop, 'aboutyou.test');
  assert.equal(notifier.sent.length, 1);
  assert.equal(notifier.sent[0].url, 'https://aboutyou.test/dress');
  assert.match(notifier.sent[0].title, /at aboutyou\.test/);
  r = await checkItem(db, db.getItem(id), { notifier, fetchOpts: fo(pages), log: quiet });
  assert.equal(r.hit, true);
  assert.equal(r.alerted, false, 'no second alert for the same shop');
  assert.equal(notifier.sent.length, 1);
});

test('a second shop reaching the target alerts separately; each shop re-arms on its own', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  const id = twoShopItem(db, { targetPrice: 150 });
  const run = (z, a) => checkItem(db, db.getItem(id), { notifier, fetchOpts: fo({ 'zalando.test': zalandoPage({ price: z }), 'aboutyou.test': dressElsewherePage({ price: a }) }), log: quiet });
  await run('179.99', '140');
  await run('145', '140'); // zalando now hits too: its own alert
  assert.equal(notifier.sent.length, 2);
  assert.deepEqual(notifier.sent.map((m) => m.url).sort(), ['https://aboutyou.test/dress', 'https://zalando.test/dress']);
  await run('145', '200'); // about you rises: re-armed, zalando still alerted
  const offers = Object.fromEntries(db.getItem(id).offers.map((o) => [o.shop, o]));
  assert.equal(offers['aboutyou.test'].alertedAt, null);
  assert.ok(offers['zalando.test'].alertedAt);
  await run('145', '120');
  assert.equal(notifier.sent.length, 3);
});

test('a discount target is measured against the price when the item was added, in any shop', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  const id = twoShopItem(db, { targetPrice: null, minDiscount: 25 });
  const run = (a) => checkItem(db, db.getItem(id), { notifier, fetchOpts: fo({ 'zalando.test': zalandoPage({ price: '179.99' }), 'aboutyou.test': dressElsewherePage({ price: a }) }), log: quiet });
  assert.equal((await run('140')).hit, false); // 22%
  const r = await run('130'); // 27.8%
  assert.equal(r.alerted, true);
  assert.match(notifier.sent[0].body, /discount 27\.8%/);
});

test('a sold-out size at one shop never alerts; the other shop still can', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  const id = twoShopItem(db, { targetPrice: 150 });
  const pages = { 'zalando.test': zalandoPage({ price: '100' , outOfStock: ['36'] }), 'aboutyou.test': dressElsewherePage({ price: '140' }) };
  const r = await checkItem(db, db.getItem(id), { notifier, fetchOpts: fo(pages), log: quiet });
  assert.equal(notifier.sent.length, 1);
  assert.equal(notifier.sent[0].url, 'https://aboutyou.test/dress');
  assert.equal(r.bestShop, 'aboutyou.test');
});

test('one shop failing is recorded on that shop only; the item is not marked failed', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  const id = twoShopItem(db, { targetPrice: 150 });
  const r = await checkItem(db, db.getItem(id), { notifier, fetchOpts: fo({ 'aboutyou.test': dressElsewherePage({ price: '140' }) }), log: quiet });
  assert.equal(r.error, undefined);
  assert.equal(r.alerted, true);
  const it = db.getItem(id);
  assert.equal(it.lastError, null);
  assert.ok(it.offers.find((o) => o.shop === 'zalando.test').lastError);
});

test('every shop failing marks the item as failed', async () => {
  const db = openMemoryDb();
  const id = twoShopItem(db);
  const r = await checkItem(db, db.getItem(id), { notifier: notifierSpy(), fetchOpts: fo({}), log: quiet });
  assert.ok(r.error);
  assert.ok(db.getItem(id).lastError);
});

test('history lists every shop and checkAll covers every shop link', async () => {
  const db = openMemoryDb();
  const id = twoShopItem(db);
  await checkAll(db, { notifier: notifierSpy(), fetchOpts: fo({ 'zalando.test': zalandoPage(), 'aboutyou.test': dressElsewherePage() }), log: quiet });
  const h = db.history(id);
  assert.equal(h.length, 2);
  assert.deepEqual(h.map((x) => x.shop).sort(), ['aboutyou.test', 'zalando.test']);
});

test('editing the target re-arms every shop; a size change follows the shops that used the old size', () => {
  const db = openMemoryDb();
  const id = twoShopItem(db);
  const [a, b] = db.getItem(id).offers;
  db.markOfferAlerted(a.id);
  db.markOfferAlerted(b.id);
  db.addOffer(id, { url: 'https://bijenkorf.test/x', shop: 'bijenkorf.test', size: 'M' });
  const it = db.getItem(id);
  db.updateItem(id, { targetPrice: 100, size: '38' }, it.version);
  const after = db.getItem(id);
  assert.ok(after.offers.every((o) => o.alertedAt === null));
  assert.deepEqual(after.offers.map((o) => o.size).sort(), ['38', '38', 'M']);
});

test('removing a shop keeps the others and writes an audit entry', () => {
  const db = openMemoryDb();
  const id = twoShopItem(db);
  const [a] = db.getItem(id).offers;
  assert.equal(db.removeOffer(id, a.id), true);
  assert.equal(db.getItem(id).offers.length, 1);
  assert.equal(db.removeOffer(id, 9999), false);
  assert.deepEqual(db.changes(id).map((c) => c.action), ['remove-shop', 'add-shop', 'create']);
});

test('opening a version 1 database gives every existing item one shop with its history and alert state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-v1-'));
  const raw = new DatabaseSync(path.join(dir, 'tracker.sqlite'));
  raw.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE login_attempts (ip TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, shop TEXT NOT NULL, name TEXT NOT NULL, brand TEXT, image TEXT, color TEXT, size TEXT, target_price REAL, min_discount REAL, reference_price REAL, currency TEXT NOT NULL DEFAULT 'EUR', last_price REAL, last_available INTEGER, last_checked_at INTEGER, last_error TEXT, alerted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE price_history (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, checked_at INTEGER NOT NULL, price REAL, available INTEGER, error TEXT);
    CREATE TABLE item_history (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL, old_json TEXT, new_json TEXT);
    INSERT INTO settings VALUES ('schema_version', '1');
    INSERT INTO items (url, shop, name, size, target_price, reference_price, last_price, last_available, last_checked_at, alerted_at, created_at, updated_at) VALUES ('https://zalando.be/a', 'zalando.be', 'Dress', '36', 100, 150, 99, 1, 5, 7, 1, 1);
    INSERT INTO price_history (item_id, checked_at, price, available) VALUES (1, 5, 99, 1);
  `);
  raw.close();
  const db = openDb(dir);
  const it = db.getItem(1);
  assert.equal(it.offers.length, 1);
  assert.equal(it.offers[0].url, 'https://zalando.be/a');
  assert.equal(it.lastPrice, 99);
  assert.equal(it.alertedAt, 7);
  assert.equal(db.history(1)[0].shop, 'zalando.be');
  db.close();
  const again = openDb(dir); // opening twice must not duplicate
  assert.equal(again.getItem(1).offers.length, 1);
  assert.equal(Number(again.getSetting('schema_version')), SCHEMA_VERSION);
  assert.equal(again.getItem(1).userId, 1, 'existing items belong to the one existing user');
  assert.equal(again.getUser(1).name, 'Dorina');
  again.close();
});

// ---- through the HTTP API ----
const shop = { other: '169.99', otherSold: [] };
const shopServer = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  if (req.url.startsWith('/zal-dress')) return res.end(zalandoPage());
  if (req.url.startsWith('/other-dress')) return res.end(dressElsewherePage({ price: shop.other, outOfStock: shop.otherSold }));
  if (req.url.startsWith('/nogtin-dress')) return res.end(dressElsewherePage({ gtins: false }));
  if (req.url.startsWith('/odd-dress')) return res.end(dressElsewherePage({ gtins: false, name: 'Wollen trui', brand: 'Other', color: 'rood' }));
  if (req.url.startsWith('/usd-dress')) return res.end(dressElsewherePage().replaceAll('EUR', 'USD'));
  if (req.url.startsWith('/jeans')) return res.end(aboutYouPage());
  if (req.url.startsWith('/bk-sandro')) return res.end(bijenkorfPage());
  if (req.url.startsWith('/other-sandro')) return res.end(sandroElsewherePage());
  res.statusCode = 404; res.end('no');
});
const pushes = [];
const ntfyServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => { const j = JSON.parse(body); pushes.push({ title: j.title, click: j.click }); res.end('{}'); });
});
let base, shopBase, cookie, appServer;
before(async () => {
  await new Promise((r) => shopServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => ntfyServer.listen(0, '127.0.0.1', r));
  shopBase = `http://127.0.0.1:${shopServer.address().port}`;
  const notifier = buildNotifier({ NTFY_URL: `http://127.0.0.1:${ntfyServer.address().port}/dorina` });
  appServer = createApp({ APP_PASSWORD: 'multi-test-pw', COOKIE_SECURE: 'false' }, { db: openMemoryDb(), notifier, finder: async (item) => { if (item.name.includes('boom')) throw new Error('About You is down'); return { candidates: [{ shop: 'About You', name: 'Cocktailjurk', url: `${shopBase}/other-dress`, source: 'barcode', match: { level: 'certain', score: 1, same: ['same barcode'], differ: [] } }] }; }, fetchOpts: { allowHosts: ['127.0.0.1'] }, log: quiet });
  await new Promise((r) => appServer.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${appServer.server.address().port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'multi-test-pw' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
});
after(() => { appServer.server.close(); shopServer.close(); ntfyServer.close(); });

const call = async (p, { method = 'GET', body } = {}) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'tracker', cookie }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const addDress = async () => (await call('/api/items', { method: 'POST', body: { url: `${shopBase}/zal-dress.html`, size: '36', targetPrice: 150 } })).data.item;

test('API: the look-up compares the new page with the watched item and saves nothing', async () => {
  const item = await addDress();
  const r = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: `${shopBase}/other-dress` } });
  assert.equal(r.status, 200);
  assert.equal(r.data.match.level, 'certain');
  assert.equal(r.data.variant.size, '36');
  assert.equal(r.data.variant.price, 169.99);
  assert.equal((await call('/api/items')).data.items.find((i) => i.id === item.id).offers.length, 1);
});

test('API: adding a shop needs the explicit confirmation and then watches both', async () => {
  const item = await addDress();
  const url = `${shopBase}/other-dress`;
  const refused = await call(`/api/items/${item.id}/offers`, { method: 'POST', body: { url } });
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /confirm/);
  const ok = await call(`/api/items/${item.id}/offers`, { method: 'POST', body: { url, confirmed: true } });
  assert.equal(ok.status, 201, JSON.stringify(ok.data));
  assert.equal(ok.data.item.offers.length, 2);
  assert.equal(ok.data.item.lastPrice, 169.99);
  assert.equal(ok.data.item.offers[0].size, '36');
  assert.equal(ok.data.item.offers[0].gtin, '4064901341871');
  const again = await call(`/api/items/${item.id}/offers`, { method: 'POST', body: { url, confirmed: true } });
  assert.equal(again.status, 409);
});

test('API: a page without barcodes is matched on brand, name and colour; an unrelated page is flagged unlikely', async () => {
  const item = await addDress();
  const likely = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: `${shopBase}/nogtin-dress` } });
  assert.equal(likely.data.match.level, 'likely');
  const odd = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: `${shopBase}/odd-dress` } });
  assert.equal(odd.data.match.level, 'unlikely');
  assert.ok(odd.data.match.differ.length);
});

test('API: size and currency problems at the other shop are explained', async () => {
  const item = await addDress();
  const size = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: `${shopBase}/jeans`, size: '36' } });
  assert.equal(size.status, 422);
  assert.match(size.data.error, /Size "36" not found/);
  const usd = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: `${shopBase}/usd-dress` } });
  assert.equal(usd.status, 422);
  assert.match(usd.data.error, /USD/);
  const bad = await call(`/api/items/${item.id}/offers/lookup`, { method: 'POST', body: { url: 'http://10.0.0.1/x' } });
  assert.equal(bad.status, 400);
  assert.equal((await call('/api/items/99999/offers/lookup', { method: 'POST', body: { url: 'x' } })).status, 404);
});

test('API: a check alerts for the cheaper shop with a link to it; removing shops keeps at least one', async () => {
  const item = await addDress();
  await call(`/api/items/${item.id}/offers`, { method: 'POST', body: { url: `${shopBase}/other-dress`, confirmed: true } });
  shop.other = '120.00';
  const before = pushes.length;
  const r = await call(`/api/items/${item.id}/check`, { method: 'POST' });
  assert.equal(r.data.result.alerted, true);
  assert.equal(pushes.length, before + 1);
  assert.equal(pushes.at(-1).click, `${shopBase}/other-dress`);
  assert.equal(r.data.item.shop, '127.0.0.1');
  assert.equal(r.data.item.lastPrice, 120);
  const [best, other] = r.data.item.offers;
  assert.equal((await call(`/api/items/${item.id}/offers/${best.id}`, { method: 'DELETE' })).status, 200);
  const last = await call(`/api/items/${item.id}/offers/${other.id}`, { method: 'DELETE' });
  assert.equal(last.status, 409);
  assert.match(last.data.error, /only shop/);
  assert.equal((await call(`/api/items/${item.id}/offers/424242`, { method: 'DELETE' })).status, 404);
  shop.other = '169.99';
});

test('API: the history shows the shop of every row', async () => {
  const item = await addDress();
  await call(`/api/items/${item.id}/offers`, { method: 'POST', body: { url: `${shopBase}/other-dress`, confirmed: true } });
  await call(`/api/items/${item.id}/check`, { method: 'POST' });
  const h = (await call(`/api/items/${item.id}/history`)).data.history;
  assert.ok(h.length >= 4);
  assert.ok(h.every((x) => x.shop));
});

test('API: search returns shop search links plus candidates, and survives a failing finder', async () => {
  const item = await addDress();
  const r = await call(`/api/items/${item.id}/offers/search`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.links.map((l) => l.key), ['zalando', 'aboutyou', 'bijenkorf']);
  assert.equal(r.data.candidates[0].match.level, 'certain');
  const boom = (await call('/api/items', { method: 'POST', body: { url: `${shopBase}/zal-dress.html`, size: '36', targetPrice: 150 } })).data.item;
  const { db } = appServer;
  db.updateItem(boom.id, { name: 'boom' }, null);
  const failed = await call(`/api/items/${boom.id}/offers/search`);
  assert.equal(failed.status, 200);
  assert.deepEqual(failed.data.candidates, []);
  assert.match(failed.data.note, /I could not search About You for you: About You is down\. Use the links below/);
  assert.equal(failed.data.links.length, 3);
  assert.equal((await call('/api/items/99999/offers/search')).status, 404);
});

test('API: a plain look-up lists tracked items the page may be the same as', async () => {
  const item = await addDress();
  const withSize = await call('/api/lookup', { method: 'POST', body: { url: `${shopBase}/other-dress`, size: '36' } });
  const top = withSize.data.similar.find((s) => s.itemId === item.id);
  assert.equal(top.match.level, 'certain');
  const noSize = await call('/api/lookup', { method: 'POST', body: { url: `${shopBase}/other-dress` } });
  assert.equal(noSize.data.similar.find((s) => s.itemId === item.id).match.level, 'certain', 'any size barcode counts when no size is chosen');
  const names = await call('/api/lookup', { method: 'POST', body: { url: `${shopBase}/nogtin-dress` } });
  assert.equal(names.data.similar.find((s) => s.itemId === item.id).match.level, 'likely');
  const unrelated = await call('/api/lookup', { method: 'POST', body: { url: `${shopBase}/jeans` } });
  assert.deepEqual(unrelated.data.similar, []);
});
