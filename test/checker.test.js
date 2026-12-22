import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDb } from '../lib/db.js';
import { checkItem, checkAll, schedule, shopFromUrl, lookup } from '../lib/checker.js';
import { zalandoPage, bijenkorfPage } from './fixtures/pages.js';

const quiet = { warn() {}, error() {}, info() {} };
const pageFetch = (pages) => async (url) => {
  const key = Object.keys(pages).find((k) => url.includes(k));
  if (!key) return new Response('nope', { status: 404 });
  return new Response(pages[key], { status: 200, headers: { 'content-type': 'text/html' } });
};
const fetchOpts = (pages) => ({ fetchImpl: pageFetch(pages), allowHosts: ['shop.example'] });
const notifierSpy = () => { const sent = []; return { sent, targets: ['spy'], send: async (m) => { sent.push(m); return ['spy']; } }; };

test('shopFromUrl strips www', () => {
  assert.equal(shopFromUrl('https://www.zalando.be/a.html'), 'zalando.be');
  assert.equal(shopFromUrl('garbage'), 'unknown');
});

test('lookup explains what went wrong in words the user can act on', async () => {
  await assert.rejects(lookup('https://shop.example/home', null, fetchOpts({ home: '<html>no data</html>' })), /no product data/);
  await assert.rejects(lookup('https://shop.example/dress', '99', fetchOpts({ dress: zalandoPage() })), /Sizes on the page: 34, 36, 38/);
  const { variant } = await lookup('https://shop.example/sandro', null, fetchOpts({ sandro: bijenkorfPage() }));
  assert.equal(variant.size, '42');
});

test('checkItem records history and alerts only on a hit', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  const id = db.insertItem({ url: 'https://shop.example/dress', shop: 'shop.example', name: 'Dress', size: '36', targetPrice: 100, referencePrice: 179.99 });
  let r = await checkItem(db, db.getItem(id), { notifier, fetchOpts: fetchOpts({ dress: zalandoPage({ price: '150' }) }), log: quiet });
  assert.equal(r.hit, false);
  assert.equal(notifier.sent.length, 0);
  r = await checkItem(db, db.getItem(id), { notifier, fetchOpts: fetchOpts({ dress: zalandoPage({ price: '99.5' }) }), log: quiet });
  assert.equal(r.alerted, true);
  assert.equal(notifier.sent.length, 1);
  assert.ok(db.getItem(id).alertedAt);
  assert.equal(db.history(id).length, 2);
});

test('a notifier failure leaves the alert armed for the next run', async () => {
  const db = openMemoryDb();
  const failing = { targets: ['x'], send: async () => { throw new Error('down'); } };
  const id = db.insertItem({ url: 'https://shop.example/dress', shop: 'shop.example', name: 'Dress', size: '34', targetPrice: 200 });
  const r = await checkItem(db, db.getItem(id), { notifier: failing, fetchOpts: fetchOpts({ dress: zalandoPage() }), log: quiet });
  assert.equal(r.hit, true);
  assert.equal(r.alerted, false);
  assert.equal(db.getItem(id).alertedAt, null);
});

test('checkAll continues past a broken item and stamps the run time', async () => {
  const db = openMemoryDb();
  const notifier = notifierSpy();
  db.insertItem({ url: 'https://shop.example/gone', shop: 'shop.example', name: 'Gone', targetPrice: 1 });
  db.insertItem({ url: 'https://shop.example/dress', shop: 'shop.example', name: 'Dress', size: '38', targetPrice: 1000 });
  const results = await checkAll(db, { notifier, fetchOpts: fetchOpts({ dress: zalandoPage() }), log: quiet });
  assert.equal(results.length, 2);
  assert.equal(results.filter((r) => r.error).length, 1);
  assert.equal(results.filter((r) => r.alerted).length, 1);
  assert.ok(Number(db.getSetting('last_check_at')) > Date.now() - 5000);
});

test('schedule arms the next run at the configured hour and runs soon when the last run is old', () => {
  const db = openMemoryDb();
  const timers = [];
  const setTimeoutImpl = (fn, ms) => { timers.push(ms); return 1; };
  // 09:30 today, hour 7 -> next run tomorrow 07:00 = 21.5 h away
  const now = () => new Date(2026, 11, 22, 9, 30, 0);
  schedule(db, {}, { hour: 7, setTimeoutImpl, now, log: quiet });
  assert.equal(timers.at(-1), 21.5 * 3600 * 1000);
  // with items and no run in 20h the first run happens in 5s
  db.insertItem({ url: 'u', shop: 's', name: 'n', targetPrice: 1 });
  schedule(db, {}, { hour: 7, setTimeoutImpl, now, log: quiet });
  assert.equal(timers.at(-1), 5000);
  // just ran: wait for tomorrow
  db.setSetting('last_check_at', String(Date.now()));
  schedule(db, {}, { hour: 23, setTimeoutImpl, now, log: quiet });
  assert.equal(timers.at(-1), 13.5 * 3600 * 1000);
});

test('an About You refusal is not blamed on the link; the server Chrome is used when given', async () => {
  const refused = async () => new Response('no', { status: 403 });
  await assert.rejects(lookup('https://www.aboutyou.be/p/cecil/shirt-pia-323', null, { fetchImpl: refused }), (e) => e.status === 502 && /refused the request from this server \(HTTP 403\)\. The link itself may be fine/.test(e.message) && !/Is it a product page/.test(e.message));
  const body = JSON.stringify({ id: 323, attributes: { name: { values: { label: 'Shirt Pia' } }, brand: { values: { label: 'Cecil' } } }, variants: [{ id: 1, price: { withTax: 1999 }, stock: { quantity: 3 }, attributes: { size: { values: { label: 'M' } } } }] });
  const { product, variant } = await lookup('https://www.aboutyou.be/p/cecil/shirt-pia-323', 'M', { fetchImpl: refused, aboutYouBrowser: async () => ({ status: 200, body }) });
  assert.equal(product.name, 'Shirt Pia');
  assert.equal(variant.price, 19.99);
});
