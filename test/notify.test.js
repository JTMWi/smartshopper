import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNotifier } from '../lib/notify.js';

const quiet = { warn() {}, error() {}, info() {} };

test('with nothing configured the alert is only logged', async () => {
  const warned = [];
  const n = buildNotifier({}, { log: { ...quiet, warn: (m) => warned.push(m) } });
  assert.deepEqual(n.targets, []);
  assert.deepEqual(await n.send({ title: 't', body: 'b', url: 'u' }), []);
  assert.match(warned[0], /no notifier configured/);
});

test('ntfy gets a JSON message with the topic from the URL and the token as Bearer', async () => {
  let got;
  const fetchImpl = async (url, init) => { got = { url, init }; return new Response('{}', { status: 200 }); };
  const n = buildNotifier({ NTFY_URL: 'https://ntfy.example/dorina-deals', NTFY_TOKEN: 'tk_test' }, { fetchImpl, log: quiet });
  assert.deepEqual(await n.send({ title: 'Jurk is now €49.99', body: 'price at or below €50', url: 'https://shop.example/p' }), ['ntfy']);
  assert.equal(got.url, 'https://ntfy.example');
  assert.equal(got.init.headers.Authorization, 'Bearer tk_test');
  const body = JSON.parse(got.init.body);
  assert.equal(body.topic, 'dorina-deals');
  assert.equal(body.title, 'Jurk is now €49.99');
  assert.equal(body.click, 'https://shop.example/p');
});

test('a failing target throws when it is the only one', async () => {
  const fetchImpl = async () => new Response('nope', { status: 500 });
  const n = buildNotifier({ NTFY_URL: 'https://ntfy.example/t' }, { fetchImpl, log: quiet });
  await assert.rejects(n.send({ title: 't', body: 'b', url: 'u' }), /ntfy answered HTTP 500/);
});

test('email target is configured from SMTP settings', () => {
  const n = buildNotifier({ SMTP_HOST: 'smtp.example', SMTP_PORT: '465', SMTP_USER: 'u', SMTP_PASS: 'p', ALERT_EMAIL_TO: 'd@example.com' }, { log: quiet });
  assert.deepEqual(n.targets, ['email']);
  const n2 = buildNotifier({ SMTP_HOST: 'smtp.example' }, { log: quiet });
  assert.deepEqual(n2.targets, [], 'no recipient: no email target');
});
