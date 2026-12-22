import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchPage, assertPublicUrl, FetchError } from '../lib/fetch-page.js';

test('private and malformed addresses are refused before any request', async () => {
  for (const bad of ['http://127.0.0.1/', 'http://10.1.2.3/x', 'http://192.168.1.10/', 'http://172.16.0.1/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://localhost:3000/', 'http://printer.local/', 'ftp://shop.example/', 'not a url']) {
    await assert.rejects(assertPublicUrl(bad), FetchError, bad);
  }
});

test('an explicitly allowed host passes even when private', async () => {
  const u = await assertPublicUrl('http://127.0.0.1:9/x', { allowHosts: ['127.0.0.1'] });
  assert.equal(u.hostname, '127.0.0.1');
});

test('fetchPage sends browser-like headers and returns the final URL', async () => {
  let seen;
  const srv = http.createServer((req, res) => {
    seen = req.headers;
    if (req.url === '/old') { res.writeHead(302, { location: '/new' }); return res.end(); }
    res.setHeader('content-type', 'text/html');
    res.end('<html>hello</html>');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const { html, finalUrl } = await fetchPage(`${base}/old`, { allowHosts: ['127.0.0.1'] });
    assert.equal(html, '<html>hello</html>');
    assert.equal(finalUrl, `${base}/new`);
    assert.match(seen['user-agent'], /Mozilla/);
    assert.match(seen['accept-language'], /nl-BE/);
  } finally {
    srv.close();
  }
});

test('HTTP errors, timeouts and oversized pages become FetchErrors with a status', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/404') { res.statusCode = 404; return res.end('no'); }
    if (req.url === '/slow') return; // never answers
    if (req.url === '/big') { res.setHeader('content-length', String(10 * 1024 * 1024)); return res.end(); }
    res.end('ok');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const opts = { allowHosts: ['127.0.0.1'] };
  try {
    await assert.rejects(fetchPage(`${base}/404`, opts), (e) => e instanceof FetchError && e.status === 502 && /404/.test(e.message));
    await assert.rejects(fetchPage(`${base}/slow`, { ...opts, timeoutMs: 100 }), (e) => e.status === 504);
    await assert.rejects(fetchPage(`${base}/big`, opts), (e) => e.status === 502 && /too large/.test(e.message));
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test('a fetch implementation can be injected (used by the checker tests)', async () => {
  const fake = async () => new Response('<html>x</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const { html } = await fetchPage('https://shop.example/p', { fetchImpl: fake, allowHosts: ['shop.example'] });
  assert.equal(html, '<html>x</html>');
});
