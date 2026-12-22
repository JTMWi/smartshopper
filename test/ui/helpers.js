// Each UI test file starts its own app server on a fresh in-memory database
// plus a stand-in shop and a stand-in ntfy, so files can run in parallel.
import http from 'node:http';
import { createApp } from '../../server.js';
import { openMemoryDb } from '../../lib/db.js';
import { buildNotifier } from '../../lib/notify.js';
import { createRemoteBrowser } from '../../lib/remote-browser.js';
import { zalandoPage, bijenkorfPage, dressElsewherePage, sandroElsewherePage, aboutYouPage, noProductPage } from '../fixtures/pages.js';

export const PASSWORD = 'ui-test-password';

export async function startStack(envOverrides = {}, { host = '127.0.0.1', browser = false } = {}) {
  const shop = { price: '179.99', outOfStock: [], otherPrice: '169.99', otherOutOfStock: [] };
  const shopServer = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url.startsWith('/browse')) return res.end(`<!doctype html><html><head><title>Stand-in shop</title><style>body{font:20px sans-serif;margin:0}a,input{display:block;height:80px;line-height:80px;width:100%;font-size:24px}#out{height:60px}.tall{height:2000px}</style></head><body><a id="dress" href="/other-dress">Green dress</a><input id="q" aria-label="Search"><div id="out"></div><a id="away" href="https://example.com/">Leave the shop</a><div class="tall"></div><p id="bottom">Bottom of the page</p><script>q.addEventListener('keydown',e=>{if(e.key==='Enter')out.textContent='Searched: '+q.value})</script></body></html>`);
    if (req.url.startsWith('/data.json')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ seenUserAgent: req.headers['user-agent'] })); }
    if (req.url.startsWith('/blocked')) { res.statusCode = 403; return res.end('Access denied'); }
    if (req.url.startsWith('/dress')) return res.end(zalandoPage({ price: shop.price, outOfStock: shop.outOfStock }));
    if (req.url.startsWith('/odd-dress')) return res.end(dressElsewherePage({ gtins: false, name: 'Wollen trui', brand: 'Other', color: 'rood' }));
    if (req.url.startsWith('/other-dress')) return res.end(dressElsewherePage({ price: shop.otherPrice, outOfStock: shop.otherOutOfStock }));
    if (req.url.startsWith('/nogtin-dress')) return res.end(dressElsewherePage({ gtins: false }));
    if (req.url.startsWith('/other-sandro')) return res.end(sandroElsewherePage());
    if (req.url.startsWith('/sandro')) return res.end(bijenkorfPage());
    if (req.url.startsWith('/jeans')) return res.end(aboutYouPage());
    res.end(noProductPage);
  });
  const pushes = [];
  const ntfyServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { pushes.push(JSON.parse(body)); res.end('{}'); });
  });
  await new Promise((r) => shopServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => ntfyServer.listen(0, '127.0.0.1', r));
  const shopBase = `http://127.0.0.1:${shopServer.address().port}`;
  const notifier = buildNotifier({ NTFY_URL: `http://127.0.0.1:${ntfyServer.address().port}/dorina` });
  const remoteBrowser = browser ? createRemoteBrowser({ extraHosts: ['127.0.0.1'], log: { warn() {}, error() {}, info() {} } }) : undefined;
  const { server } = createApp({ APP_PASSWORD: PASSWORD, COOKIE_SECURE: 'false', ...(browser ? { IN_APP_BROWSER: 'true' } : {}), ...envOverrides }, { db: openMemoryDb(), notifier, remoteBrowser, ...(browser ? { links: () => [{ key: 'aboutyou', name: 'About You', query: 'Swing cocktailjurk', url: `${shopBase}/browse` }] } : {}), finder: async () => ({ candidates: [{ shop: 'About You', name: 'Cocktailjurk', brand: 'Swing', color: 'Groen', url: `${shopBase}/other-dress`, source: 'barcode', match: { level: 'certain', score: 1, same: ['same barcode (GTIN) for this size'], differ: [] } }] }), fetchOpts: { allowHosts: ['127.0.0.1'] }, log: { warn() {}, error() {}, info() {} } });
  await new Promise((r) => server.listen(0, host, r));
  const base = `http://${host}:${server.address().port}`;
  return {
    base, shopBase, shop, pushes,
    remotePage: () => remoteBrowser.pageOf(1),
    readData: (u) => remoteBrowser.readData(u),
    stop: async () => { await remoteBrowser?.shutdown(); server.close(); shopServer.close(); ntfyServer.close(); },
  };
}

export async function signIn(page, base) {
  await page.goto(base + '/');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('button', { name: 'Check all now' }).waitFor();
}
