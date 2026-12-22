import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAuth, clientIp, hashPassword } from '../lib/auth.js';
import { openMemoryDb } from '../lib/db.js';

test('a missing or default password refuses to start', () => {
  assert.throws(() => buildAuth(openMemoryDb(), {}), /APP_PASSWORD/);
  assert.throws(() => buildAuth(openMemoryDb(), { APP_PASSWORD: 'change-me' }), /APP_PASSWORD/);
});

test('scrypt hashes differ per salt and verify with the same salt', () => {
  const a = hashPassword('secret');
  const b = hashPassword('secret');
  assert.notDeepEqual(a.key, b.key);
  assert.deepEqual(hashPassword('secret', a.salt).key, a.key);
});

test('login succeeds, sets a cookie, and the session is found again', () => {
  const db = openMemoryDb();
  const auth = buildAuth(db, { APP_PASSWORD: 'pw-for-test' }, { cookieSecure: true });
  const r = auth.login('1.2.3.4', 'pw-for-test');
  assert.equal(r.ok, true);
  assert.match(r.cookie, /^smartshopper_sid=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=\d+; Secure$/);
  const sid = auth.sessionFrom({ headers: { cookie: `sid=someone-elses; other=1; ${r.cookie.split(';')[0]}` } });
  assert.ok(sid);
  assert.match(auth.logout(sid), /Max-Age=0/);
  assert.equal(auth.sessionFrom({ headers: { cookie: `smartshopper_sid=${sid}` } }), null);
});

test('five wrong passwords lock the address for a while; a right one clears it', () => {
  const db = openMemoryDb();
  const auth = buildAuth(db, { APP_PASSWORD: 'pw-for-test' });
  for (let i = 0; i < 5; i++) assert.equal(auth.login('9.9.9.9', 'wrong').status, 401);
  const locked = auth.login('9.9.9.9', 'pw-for-test');
  assert.equal(locked.status, 429, 'even the right password is refused while locked');
  assert.equal(auth.login('8.8.8.8', 'pw-for-test').ok, true, 'other addresses are not affected');
  db.raw.prepare('UPDATE login_attempts SET locked_until = 0').run(); // time passes
  assert.equal(auth.login('9.9.9.9', 'pw-for-test').ok, true);
  assert.equal(db.getAttempts('9.9.9.9').failures, 0);
});

test('expired sessions are not accepted and get purged', () => {
  const db = openMemoryDb();
  db.createSession('old', -1000);
  db.createSession('fresh', 60000);
  assert.equal(db.getSession('old'), null);
  assert.ok(db.getSession('fresh'));
  db.purgeSessions();
  assert.equal(db.raw.prepare('SELECT count(*) AS n FROM sessions').get().n, 1);
});

test('client IP is read from the right of X-Forwarded-For over a fixed number of hops', () => {
  const req = { headers: { 'x-forwarded-for': 'spoofed, 203.0.113.5, 10.0.0.2' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(clientIp(req, 0), '127.0.0.1');
  assert.equal(clientIp(req, 1), '10.0.0.2');
  assert.equal(clientIp(req, 2), '203.0.113.5');
  assert.equal(clientIp({ headers: {}, socket: { remoteAddress: '::1' } }, 1), '::1', 'no header: fall back to the socket');
});
