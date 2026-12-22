import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openMemoryDb } from '../lib/db.js';
import { buildPush } from '../lib/webpush.js';
import { buildNotifier } from '../lib/notify.js';
import { checkAll } from '../lib/checker.js';
import { createApp } from '../server.js';
import { zalandoPage } from './fixtures/pages.js';

const quiet = { warn() {}, error() {}, info() {} };
const sub = (n = 1) => ({ endpoint: `https://push.example/${n}`, keys: { p256dh: `p${n}`, auth: `a${n}` } });

test('users: the default user exists, items and sessions belong to a user, listings are per user', () => {
  const db = openMemoryDb();
  assert.equal(db.getUser(1).name, 'Dorina');
  const other = db.raw.prepare("INSERT INTO users (name, created_at) VALUES ('Other', 1)").run().lastInsertRowid;
  const a = db.insertItem({ url: 'u1', shop: 's', name: 'A', targetPrice: 1 });
  const b = db.insertItem({ userId: Number(other), url: 'u2', shop: 's', name: 'B', targetPrice: 1 });
  assert.deepEqual(db.listItems(1).map((i) => i.id), [a]);
  assert.deepEqual(db.listItems(Number(other)).map((i) => i.id), [b]);
  assert.equal(db.listItems().length, 2);
  db.createSession('sid1', 1000, Number(other));
  assert.equal(db.getSession('sid1').user_id, Number(other));
  db.updateUser(Number(other), { ntfyTopic: 'other-topic', email: 'o@example.com' });
  assert.deepEqual(db.getUser(Number(other)), { id: Number(other), name: 'Other', ntfyTopic: 'other-topic', email: 'o@example.com' });
});

test('push: VAPID keys are made once and kept; subscriptions are stored per user and replaced by endpoint', () => {
  const db = openMemoryDb();
  const p1 = buildPush(db, {});
  const p2 = buildPush(db, {});
  assert.ok(p1.publicKey.length > 40);
  assert.equal(p1.publicKey, p2.publicKey);
  assert.equal(buildPush(db, { VAPID_PUBLIC_KEY: 'x', VAPID_PRIVATE_KEY: 'y' }).publicKey, 'x');
  db.addPush(1, sub(1));
  db.addPush(1, { endpoint: sub(1).endpoint, keys: { p256dh: 'new', auth: 'new' } });
  assert.deepEqual(db.listPush(1), [{ endpoint: sub(1).endpoint, keys: { p256dh: 'new', auth: 'new' } }]);
});

test('push: sends to every subscription, high urgency, drops subscriptions the phone has deleted', async () => {
  const db = openMemoryDb();
  const calls = [];
  const gone = Object.assign(new Error('gone'), { statusCode: 410 });
  const push = buildPush(db, {}, { sender: async (s, payload, opts) => { calls.push({ s, payload: JSON.parse(payload), opts }); if (s.endpoint.endsWith('/2')) throw gone; } });
  db.addPush(1, sub(1));
  db.addPush(1, sub(2));
  const n = await push.sendTo(1, { title: 'T', body: 'B', url: 'https://shop/x' });
  assert.equal(n, 1);
  assert.equal(calls[0].opts.urgency, 'high');
  assert.deepEqual(calls[0].payload, { title: 'T', body: 'B', url: 'https://shop/x' });
  assert.deepEqual(db.listPush(1).map((s) => s.endpoint), [sub(1).endpoint]);
  assert.equal(await push.sendTo(99, { title: 'T', body: 'B', url: 'u' }), 0);
  const broken = buildPush(db, {}, { sender: async () => { throw new Error('push service down'); } });
  await assert.rejects(broken.sendTo(1, { title: 'T', body: 'B', url: 'u' }), /push service down/);
});

test('notifier: ntfy topic and email follow the user; web push is skipped when the user has no phone', async () => {
  const sent = [];
  const fetchImpl = async (url, opts) => { sent.push(JSON.parse(opts.body)); return new Response('{}'); };
  const db = openMemoryDb();
  const push = buildPush(db, {}, { sender: async () => {} });
  const n = buildNotifier({ NTFY_URL: 'https://ntfy.example/default-topic' }, { fetchImpl, push, log: quiet });
  assert.deepEqual(n.targets, ['ntfy', 'web push']);
  await n.send({ title: 'a', body: 'b', url: 'u' }, { id: 1, ntfyTopic: 'dorina-own' });
  await n.send({ title: 'a', body: 'b', url: 'u' }, { id: 1 });
  await n.send({ title: 'a', body: 'b', url: 'u' });
  assert.deepEqual(sent.map((m) => m.topic), ['dorina-own', 'default-topic', 'default-topic']);
  // only web push configured and nobody subscribed: nothing to send, no error
  const only = buildNotifier({}, { push, log: quiet });
  assert.deepEqual(await only.send({ title: 'a', body: 'b', url: 'u' }, { id: 1 }), []);
  db.addPush(1, sub(1));
  assert.deepEqual(await only.send({ title: 'a', body: 'b', url: 'u' }, { id: 1 }), ['web push']);
});

test('the daily check reads each product once however many users watch it, and alerts each user', async () => {
  const db = openMemoryDb();
  const other = Number(db.raw.prepare("INSERT INTO users (name, ntfy_topic, created_at) VALUES ('Other', 'other-topic', 1)").run().lastInsertRowid);
  for (const userId of [1, other]) db.insertItem({ userId, url: 'https://shop.example/dress', shop: 'shop.example', name: 'Dress', size: '36', targetPrice: 500, referencePrice: 600 });
  let fetches = 0;
  const fetchImpl = async () => { fetches++; return new Response(zalandoPage({ price: '100' }), { status: 200, headers: { 'content-type': 'text/html' } }); };
  const told = [];
  const notifier = { targets: ['spy'], send: async (m, user) => { told.push(user.id); } };
  const results = await checkAll(db, { notifier, fetchOpts: { fetchImpl, allowHosts: ['shop.example'] }, log: quiet });
  assert.equal(results.length, 2);
  assert.equal(fetches, 1);
  assert.deepEqual(told.sort(), [1, other].sort());
});

test('checkAll for one user leaves the others alone and does not stamp the global run time', async () => {
  const db = openMemoryDb();
  const other = Number(db.raw.prepare("INSERT INTO users (name, created_at) VALUES ('Other', 1)").run().lastInsertRowid);
  db.insertItem({ userId: 1, url: 'https://shop.example/a', shop: 's', name: 'A', targetPrice: 1 });
  db.insertItem({ userId: other, url: 'https://shop.example/b', shop: 's', name: 'B', targetPrice: 1 });
  const seen = [];
  const fetchImpl = async (u) => { seen.push(u); return new Response('<html></html>'); };
  const r = await checkAll(db, { userId: 1, notifier: { send: async () => {} }, fetchOpts: { fetchImpl, allowHosts: ['shop.example'] }, log: quiet });
  assert.equal(r.length, 1);
  assert.equal(seen.length, 1);
  assert.equal(db.getSetting('last_check_at'), null);
});

// ---- over HTTP: a second user sees nothing of the first; push endpoints ----
let base, cookie, otherCookie, app, otherItemId;
const pushed = [];
before(async () => {
  const shop = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(zalandoPage()); });
  await new Promise((r) => shop.listen(0, '127.0.0.1', r));
  app = createApp({ APP_PASSWORD: 'users-test-pw', COOKIE_SECURE: 'false' }, { db: openMemoryDb(), notifier: { targets: [], send: async () => [] }, fetchOpts: { allowHosts: ['127.0.0.1'] }, pushSender: async (s, p) => { pushed.push(JSON.parse(p)); }, log: quiet });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'users-test-pw' }) });
  cookie = login.headers.get('set-cookie').split(';')[0];
  // A second user, signed in by hand (there is no sign-up yet: this only proves the scoping).
  const otherId = Number(app.db.raw.prepare("INSERT INTO users (name, created_at) VALUES ('Other', 1)").run().lastInsertRowid);
  app.db.createSession('other-session-id', 1e9, otherId);
  otherCookie = 'smartshopper_sid=other-session-id';
  otherItemId = app.db.insertItem({ userId: otherId, url: 'https://x.test/p', shop: 'x.test', name: 'Theirs', targetPrice: 1 });
  app.shop = shop;
  app.shopBase = `http://127.0.0.1:${shop.address().port}`;
});
after(() => { app.server.close(); app.shop.close(); });

const call = async (p, { method = 'GET', body, as = cookie } = {}) => {
  const res = await fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'tracker', cookie: as }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

test('API: users only see and touch their own items', async () => {
  const mine = (await call('/api/items', { method: 'POST', body: { url: `${app.shopBase}/dress.html`, size: '36', targetPrice: 120 } })).data.item;
  assert.equal(mine.userId, 1);
  assert.deepEqual((await call('/api/items')).data.items.map((i) => i.id), [mine.id]);
  assert.deepEqual((await call('/api/items', { as: otherCookie })).data.items.map((i) => i.id), [otherItemId]);
  for (const [m, p] of [['GET', `/api/items/${otherItemId}/history`], ['DELETE', `/api/items/${otherItemId}`], ['POST', `/api/items/${otherItemId}/check`], ['GET', `/api/items/${otherItemId}/offers/search`]]) {
    assert.equal((await call(p, { method: m })).status, 404, `${m} ${p} for someone else's item`);
  }
  assert.equal((await call(`/api/items/${mine.id}/history`, { as: otherCookie })).status, 404);
  const sim = await call('/api/lookup', { method: 'POST', body: { url: `${app.shopBase}/dress.html`, size: '36' }, as: otherCookie });
  assert.deepEqual(sim.data.similar, [], 'suggestions never reveal another user\'s items');
});

test('API: push key, subscribe, test, unsubscribe', async () => {
  const key = (await call('/api/push/key')).data;
  assert.equal(key.enabled, true);
  assert.ok(key.publicKey);
  assert.equal(key.subscribed, 0);
  assert.equal((await call('/api/push/test', { method: 'POST' })).status, 409);
  assert.equal((await call('/api/push/subscribe', { method: 'POST', body: { subscription: { endpoint: 'http://insecure.example/1', keys: { p256dh: 'a', auth: 'b' } } } })).status, 400);
  assert.equal((await call('/api/push/subscribe', { method: 'POST', body: { subscription: sub(5) } })).status, 200);
  assert.equal((await call('/api/push/key')).data.subscribed, 1);
  assert.equal((await call('/api/push/key', { as: otherCookie })).data.subscribed, 0, 'subscriptions are per user');
  const t = await call('/api/push/test', { method: 'POST' });
  assert.equal(t.data.delivered, 1);
  assert.equal(pushed.at(-1).title, 'SmartShopper');
  await call('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub(5).endpoint } });
  assert.equal((await call('/api/push/key')).data.subscribed, 0);
  assert.equal((await call('/api/session')).data.notifiers.includes('web push'), true);
});

test('feature flag: ABOUTYOU_API=false switches the About You API off everywhere', async () => {
  const off = createApp({ APP_PASSWORD: 'users-test-pw', COOKIE_SECURE: 'false', ABOUTYOU_API: 'false' }, { db: openMemoryDb(), notifier: { targets: [], send: async () => [] }, log: quiet });
  await new Promise((r) => off.server.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${off.server.address().port}`;
  const login = await fetch(b + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'users-test-pw' }) });
  const c = login.headers.get('set-cookie').split(';')[0];
  const s = await (await fetch(b + '/api/session', { headers: { cookie: c } })).json();
  assert.equal(s.aboutYou, false);
  off.server.close();
});
