import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './lib/db.js';
import { buildAuth, clientIp } from './lib/auth.js';
import { buildNotifier } from './lib/notify.js';
import { lookup, checkItem, checkAll, schedule, shopFromUrl } from './lib/checker.js';
import { parseRule as parseRuleRaw } from './lib/alert-rules.js';
import { compareItems } from './lib/match.js';
import { searchLinks } from './lib/search-links.js';
import { findCandidates } from './lib/finder.js';
import { buildPush } from './lib/webpush.js';
import { createRemoteBrowser } from './lib/remote-browser.js';

function parseRule(input) {
  try {
    return parseRuleRaw(input);
  } catch (e) {
    throw Object.assign(e, { status: 400 });
  }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function createApp(env = process.env, { db, notifier, fetchOpts, finder = findCandidates, links: linksFor = searchLinks, pushSender, remoteBrowser, log = console } = {}) {
  db ??= openDb(env.DATA_DIR || './data');
  const push = buildPush(db, env, { sender: pushSender });
  notifier ??= buildNotifier(env, { log, push });
  // The in-app browser is opt-in: it needs Chrome on the server (see README).
  const browserOn = env.IN_APP_BROWSER === 'true';
  remoteBrowser ??= browserOn ? createRemoteBrowser({ log }) : null;
  // About You's storefront API is unofficial: one switch turns off every use of it.
  const aboutYouOn = env.ABOUTYOU_API !== 'false';
  fetchOpts = aboutYouOn ? fetchOpts : { ...fetchOpts, aboutYouApi: false };
  // About You turns away plain server requests; with the in-app browser on, its Chrome asks instead.
  if (browserOn && remoteBrowser && !fetchOpts?.aboutYouBrowser) fetchOpts = { ...fetchOpts, aboutYouBrowser: (u) => remoteBrowser.readData(u) };
  const auth = buildAuth(db, env, { cookieSecure: env.COOKIE_SECURE === 'true' });
  const hops = Number(env.TRUSTED_PROXY_HOPS || 0);
  const publicDir = path.join(__dirname, 'public');
  const libDir = path.join(__dirname, 'lib');

  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };

  function send(res, status, body, headers = {}) {
    const isJson = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
    const payload = isJson ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'content-type': isJson ? 'application/json; charset=utf-8' : headers['content-type'] || 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      ...securityHeaders(env),
      ...headers,
    });
    res.end(payload);
  }

  function serveStatic(req, res, urlPath) {
    let rel = urlPath === '/' ? '/index.html' : urlPath;
    let root = publicDir;
    if (rel.startsWith('/lib/')) {
      root = libDir;
      rel = rel.slice(4);
    }
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return send(res, 404, 'Not found');
    const ext = path.extname(file);
    // The page and its scripts must always be from the same release: after an
    // update an old cached script next to a new page leaves buttons dead. So
    // the browser asks every time ("no-cache") and gets a tiny 304 when
    // nothing changed.
    const st = fs.statSync(file);
    const etag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
    const headers = { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.html' ? 'no-store' : 'no-cache', etag, ...securityHeaders(env) };
    if (ext !== '.html' && req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > 64 * 1024) throw Object.assign(new Error('Body too large'), { status: 413 });
      chunks.push(c);
    }
    if (!chunks.length) return {};
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw Object.assign(new Error('Invalid JSON'), { status: 400 });
    }
  }

  /** Reads the page of another shop and says how well it matches the watched item. */
  async function lookupOffer(item, body) {
    const wantSize = body.size || item.size || null;
    const { product, variant, finalUrl } = await lookup(String(body.url || ''), wantSize, fetchOpts);
    if (variant?.currency && variant.currency !== item.currency) {
      throw Object.assign(new Error(`This shop prices in ${variant.currency}, the item is watched in ${item.currency}. I can't compare them.`), { status: 422 });
    }
    const match = compareItems(
      { brand: item.brand, name: item.name, color: item.color, gtins: item.offers.map((o) => o.gtin) },
      { brand: product.brand, name: product.name, color: product.color, gtin: variant?.gtin },
    );
    return { product, variant, finalUrl, match, duplicate: item.offers.some((o) => o.url === finalUrl) };
  }

  /** Items already watched that this page may be the same as, best first. */
  function similarItems(product, variant, finalUrl, size, uid) {
    const out = [];
    for (const item of db.listItems(uid)) {
      if (item.offers.some((o) => o.url === finalUrl)) continue;
      const known = item.offers.map((o) => o.gtin).filter(Boolean);
      // With no size chosen any size's barcode may match; with a size only that size's counts.
      const gtin = size ? variant?.gtin : product.variants.map((v) => v.gtin).find((g) => g && known.includes(g)) ?? null;
      const match = compareItems({ brand: item.brand, name: item.name, color: item.color, gtins: known }, { brand: product.brand, name: product.name, color: product.color, gtin });
      if (match.level === 'unlikely') continue;
      out.push({ itemId: item.id, name: item.name, brand: item.brand, image: item.image, size: item.size, shop: item.shop, match });
    }
    return out.sort((a, b) => b.match.score - a.match.score).slice(0, 3);
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const method = req.method;

    // Public: static files and login.
    if (method === 'GET' && (p === '/' || p === '/add' || p === '/shortcut' || p.startsWith('/lib/') || /\.(js|css|webmanifest|svg|png)$/.test(p))) {
      return serveStatic(req, res, p === '/add' ? '/' : p === '/shortcut' ? '/shortcut.html' : p);
    }
    if (p === '/api/login' && method === 'POST') {
      const body = await readJson(req);
      const r = auth.login(clientIp(req, hops), body.password);
      if (!r.ok) return send(res, r.status, { error: r.error });
      return send(res, 200, { ok: true }, { 'set-cookie': r.cookie });
    }

    const sid = auth.sessionFrom(req);
    if (p === '/api/session' && method === 'GET') return send(res, 200, { loggedIn: !!sid, notifiers: [...notifier.targets, ...(push.enabled ? ['web push'] : [])], aboutYou: aboutYouOn, browser: !!(browserOn && remoteBrowser) });
    if (!sid) return send(res, 401, { error: 'Please sign in' });
    const uid = db.getSession(sid).user_id;
    req.signedIn = true;
    const user = db.getUser(uid);
    /** One of this user's items, or null: other users' items are invisible. */
    const ownItem = (id) => {
      const it = db.getItem(id);
      return it && it.userId === uid ? it : null;
    };

    // CSRF: every state-changing call must carry the custom header.
    if (method !== 'GET' && req.headers['x-requested-with'] !== 'tracker') return send(res, 403, { error: 'Missing request header' });

    // In-app browser: one per user, shops only.
    if (p.startsWith('/api/browser')) {
      if (!browserOn || !remoteBrowser) return send(res, 404, { error: 'The in-app browser is switched off on this server' });
      if (p === '/api/browser/shops' && method === 'GET') return send(res, 200, { shops: remoteBrowser.shops(env.SEARCH_COUNTRY || 'be'), viewport: remoteBrowser.viewport, state: await remoteBrowser.state(uid) });
      if (p === '/api/browser/open' && method === 'POST') return send(res, 200, { state: await remoteBrowser.open(uid, String((await readJson(req)).url || '')) });
      if (p === '/api/browser/input' && method === 'POST') return send(res, 200, { state: await remoteBrowser.input(uid, await readJson(req)) });
      if (p === '/api/browser/state' && method === 'GET') return send(res, 200, { state: await remoteBrowser.state(uid) });
      if (p === '/api/browser/shot' && method === 'GET') return send(res, 200, await remoteBrowser.screenshot(uid), { 'content-type': 'image/jpeg' });
      if (p === '/api/browser/close' && method === 'POST') { await remoteBrowser.close(uid); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'Not found' });
    }

    // Web Push: the page asks for the key, subscribes from a tap, and sends the subscription here.
    if (p === '/api/push/key' && method === 'GET') return send(res, 200, { enabled: push.enabled, publicKey: push.publicKey, subscribed: db.listPush(uid).length });
    if (p === '/api/push/subscribe' && method === 'POST') {
      const sub = (await readJson(req)).subscription;
      const okShape = sub && typeof sub.endpoint === 'string' && /^https:\/\//.test(sub.endpoint) && sub.keys?.p256dh && sub.keys?.auth;
      if (!okShape) return send(res, 400, { error: 'That is not a push subscription' });
      db.addPush(uid, sub);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/push/unsubscribe' && method === 'POST') {
      const endpoint = (await readJson(req)).endpoint;
      if (db.listPush(uid).some((s) => s.endpoint === endpoint)) db.removePush(endpoint);
      return send(res, 200, { ok: true });
    }
    if (p === '/api/push/test' && method === 'POST') {
      if (!db.listPush(uid).length) return send(res, 409, { error: 'This phone is not subscribed yet' });
      const n = await push.sendTo(uid, { title: 'SmartShopper', body: 'Alerts work on this phone.', url: '/' });
      return send(res, 200, { delivered: n });
    }

    if (p === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'set-cookie': auth.logout(sid) });

    if (p === '/api/items' && method === 'GET') return send(res, 200, { items: db.listItems(uid) });

    if (p === '/api/lookup' && method === 'POST') {
      const body = await readJson(req);
      const { product, variant, finalUrl } = await lookup(String(body.url || ''), body.size || null, fetchOpts);
      return send(res, 200, { product, variant, similar: similarItems(product, variant, finalUrl, body.size, uid) });
    }

    if (p === '/api/items' && method === 'POST') {
      const body = await readJson(req);
      const rule = parseRule(body);
      const { product, variant, finalUrl } = await lookup(String(body.url || ''), body.size || null, fetchOpts);
      const id = db.insertItem({
        userId: uid,
        url: finalUrl,
        shop: shopFromUrl(finalUrl),
        name: product.name,
        brand: product.brand,
        image: product.image,
        color: product.color,
        size: variant?.size || body.size || null,
        gtin: variant?.gtin ?? null,
        sku: variant?.sku ?? null,
        targetPrice: rule.targetPrice,
        minDiscount: rule.minDiscount,
        referencePrice: variant?.price ?? null,
        currency: variant?.currency || 'EUR',
        lastPrice: variant?.price ?? null,
        lastAvailable: variant ? variant.available : null,
        lastCheckedAt: Date.now(),
      });
      db.recordCheck(id, { price: variant?.price ?? null, available: variant?.available ?? null });
      return send(res, 201, { item: db.getItem(id) });
    }

    // Another shop for an item that is already watched.
    const om = /^\/api\/items\/(\d+)\/offers(?:\/(lookup|search|\d+))?$/.exec(p);
    if (om) {
      const item = ownItem(Number(om[1]));
      if (!item) return send(res, 404, { error: 'Item not found' });
      const sub = om[2];
      if (sub === 'search' && method === 'GET') {
        const fallbackCountry = env.SEARCH_COUNTRY || 'be';
        const links = linksFor(item, { fallbackCountry });
        try {
          const found = await finder(item, { fallbackCountry, aboutYou: aboutYouOn, braveKey: env.BRAVE_API_KEY, api: { fetchImpl: fetchOpts?.fetchImpl, apiBase: fetchOpts?.aboutYouApiBase, viaBrowser: fetchOpts?.aboutYouBrowser } });
          return send(res, 200, { links, candidates: found.candidates, note: found.note });
        } catch (e) {
          log.warn(`[finder] ${e.message}`);
          return send(res, 200, { links, candidates: [], note: `I could not search About You for you: ${e.message}. Use the links below to find the item yourself, then paste its link here.` });
        }
      }
      if (sub === 'lookup' && method === 'POST') {
        const body = await readJson(req);
        const found = await lookupOffer(item, body);
        return send(res, 200, { product: found.product, variant: found.variant, match: found.match, duplicate: found.duplicate });
      }
      if (!sub && method === 'POST') {
        const body = await readJson(req);
        if (body.confirmed !== true) return send(res, 400, { error: 'Please confirm that this is the same item' });
        const found = await lookupOffer(item, body);
        if (found.duplicate) return send(res, 409, { error: 'This link is already watched for this item' });
        const price = found.variant?.price ?? null;
        db.addOffer(item.id, {
          url: found.finalUrl,
          shop: shopFromUrl(found.finalUrl),
          size: found.variant?.size || body.size || item.size || null,
          gtin: found.variant?.gtin ?? null,
          sku: found.variant?.sku ?? null,
          lastPrice: price,
          lastAvailable: found.variant ? found.variant.available : null,
          lastCheckedAt: Date.now(),
        });
        const added = db.getItem(item.id).offers.find((o) => o.url === found.finalUrl);
        db.recordOfferCheck(added.id, { price, available: found.variant?.available ?? null });
        return send(res, 201, { item: db.getItem(item.id), match: found.match });
      }
      if (sub && /^\d+$/.test(sub) && method === 'DELETE') {
        if (!item.offers.some((o) => o.id === Number(sub))) return send(res, 404, { error: 'Shop link not found' });
        if (item.offers.length <= 1) return send(res, 409, { error: 'This is the only shop for this item. Remove the item instead.' });
        db.removeOffer(item.id, Number(sub));
        return send(res, 200, { item: db.getItem(item.id) });
      }
    }

    const m = /^\/api\/items\/(\d+)(\/(check|history))?$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      const item = ownItem(id);
      if (!item) return send(res, 404, { error: 'Item not found' });
      if (!m[3] && method === 'PATCH') {
        const body = await readJson(req);
        const rule = parseRule({ targetPrice: body.targetPrice ?? item.targetPrice, minDiscount: body.minDiscount ?? item.minDiscount });
        try {
          const updated = db.updateItem(id, { ...rule, size: body.size === undefined ? undefined : body.size || null }, body.version);
          return send(res, 200, { item: updated });
        } catch (e) {
          if (e.status === 409) return send(res, 409, { error: e.message, item: e.current });
          throw e;
        }
      }
      if (!m[3] && method === 'DELETE') {
        db.deleteItem(id);
        return send(res, 200, { ok: true });
      }
      if (m[3] === 'check' && method === 'POST') {
        const r = await checkItem(db, item, { notifier, fetchOpts, log });
        return send(res, 200, { result: { price: r.price, available: r.available, hit: r.hit, reason: r.reason, alerted: r.alerted, error: r.error }, item: db.getItem(id) });
      }
      if (m[3] === 'history' && method === 'GET') return send(res, 200, { history: db.history(id) });
    }

    if (p === '/api/check' && method === 'POST') {
      const results = await checkAll(db, { notifier, fetchOpts, log, userId: uid });
      return send(res, 200, { checked: results.length, alerts: results.filter((r) => r.alerted).length, errors: results.filter((r) => r.error).length });
    }

    return send(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      // An error that carries a status was written for Dorina ("Shop answered HTTP 403"): show it as it is.
      // One without is a fault in this app: log it, and tell only someone signed in what it was.
      const status = e.status || 500;
      if (!e.status) log.error(e);
      else if (status >= 500) log.warn(`[${req.method} ${req.url}] ${e.message}`);
      const text = e.status ? e.message : req.signedIn ? `Something went wrong on the server: ${e.message}` : 'Something went wrong';
      send(res, status, { error: text, sizes: e.sizes });
    });
  });

  return { server, db, notifier, auth, remoteBrowser, fetchOpts };
}

function securityHeaders(env) {
  const h = {
    'content-security-policy': "default-src 'self'; img-src 'self' https: data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
  };
  if (env.COOKIE_SECURE === 'true') h['strict-transport-security'] = 'max-age=31536000';
  return h;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  loadDotEnv();
  const { server, db, notifier, fetchOpts } = createApp(process.env);
  const port = Number(process.env.PORT || 3000);
  server.listen(port, () => console.info(`SmartShopper listening on :${port}. Alerts via: ${notifier.targets.join(', ') || 'log only'}`));
  // The daily check reads shops the same way a lookup does (About You switch, Chrome fallback).
  schedule(db, { notifier, fetchOpts, log: console }, { hour: Number(process.env.CHECK_HOUR || 7) });
  setInterval(() => db.purgeSessions(), 6 * 3600 * 1000).unref();
}

export function loadDotEnv(file = path.join(__dirname, '.env')) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
