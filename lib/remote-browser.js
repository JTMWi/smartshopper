// The in-app browser: a real Chrome on the server, shown in the app as a live
// picture and steered by the person's own taps, scrolling and typing.
//
// What it is: an ordinary Chrome with an ordinary Chrome name and Belgian
// language settings, coming from the home connection. What it is not: there
// are no fingerprint patches, no scripted "human" mouse movement and no
// CAPTCHA solving. A CAPTCHA appears in the picture and the person solves it.
//
// Safety: the address bar can only go to the configured shops, and nothing on
// the page may load from a private network address, so the browser cannot be
// used to reach the home network.
import net from 'node:net';

export const DEFAULT_SHOPS = [
  { key: 'zalando', name: 'Zalando', hosts: /(^|\.)zalando\.(be|nl|fr|de|lu)$/, start: { be: 'https://www.zalando.be/', nl: 'https://www.zalando.nl/', fr: 'https://www.zalando.fr/', de: 'https://www.zalando.de/' } },
  { key: 'aboutyou', name: 'About You', hosts: /(^|\.)aboutyou\.(be|nl|fr|de)$/, start: { be: 'https://www.aboutyou.be/', nl: 'https://www.aboutyou.nl/', fr: 'https://www.aboutyou.fr/', de: 'https://www.aboutyou.de/' } },
  { key: 'bijenkorf', name: 'De Bijenkorf', hosts: /(^|\.)debijenkorf\.(be|nl)$/, start: { be: 'https://www.debijenkorf.be/', nl: 'https://www.debijenkorf.nl/' } },
  // Browsing only: these two forbid automated reading in their terms, so they are not part of the daily search links.
  { key: 'asos', name: 'ASOS', hosts: /(^|\.)asos\.com$/, start: { be: 'https://www.asos.com/nl/', nl: 'https://www.asos.com/nl/', fr: 'https://www.asos.com/fr/', de: 'https://www.asos.com/de/' } },
  { key: 'amazon', name: 'Amazon', hosts: /(^|\.)amazon\.(com\.be|nl|fr|de)$/, start: { be: 'https://www.amazon.com.be/', nl: 'https://www.amazon.nl/', fr: 'https://www.amazon.fr/', de: 'https://www.amazon.de/' } },
];

const VIEWPORT = { width: 390, height: 760 };
const IDLE_MS = 5 * 60 * 1000;
// The name a current Chrome on Android gives itself; without it a windowless Chrome says "HeadlessChrome".
const USER_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

export class BrowserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function isPrivateHost(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan')) return true;
  if (net.isIPv4(h)) {
    const [a, b] = h.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  if (net.isIPv6(h)) return h === '::1' || h === '::' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:');
  return false;
}

/**
 * @param {object} o
 * @param {() => Promise<{launch: Function}>} [o.loadChromium] returns Playwright's chromium; injectable for tests
 * @param {string[]} [o.extraHosts] exact hostnames allowed besides the shops (tests use the stand-in shop)
 */
export function createRemoteBrowser({ loadChromium, shops = DEFAULT_SHOPS, extraHosts = [], dataHosts = ['api-cloud.aboutyou.de'], idleMs = IDLE_MS, log = console, setTimeoutImpl = setTimeout, clearTimeoutImpl = clearTimeout } = {}) {
  loadChromium ??= async () => (await import('playwright')).chromium;
  let browser = null;
  const sessions = new Map(); // userId -> { context, page, timer, blocked }

  const allowed = (url) => {
    let u;
    try { u = new URL(url); } catch { return false; }
    if (!/^https?:$/.test(u.protocol)) return false;
    if (extraHosts.includes(u.hostname)) return true;
    return u.protocol === 'https:' && shops.some((s) => s.hosts.test(u.hostname));
  };

  async function available() {
    try { return !!(await loadChromium()); } catch { return false; }
  }

  function touch(userId) {
    const s = sessions.get(userId);
    if (!s) return;
    clearTimeoutImpl(s.timer);
    s.timer = setTimeoutImpl(() => close(userId).catch(() => {}), idleMs);
    s.timer?.unref?.();
  }

  let reads = 0; // data reads in flight; the browser must not be closed under them

  async function ensureBrowser() {
    if (browser) return browser;
    let chromium;
    try { chromium = await loadChromium(); } catch { throw new BrowserError('The in-app browser is not installed on this server', 501); }
    try {
      browser = await chromium.launch({ headless: true });
    } catch (e) {
      log.warn(`[browser] ${e.message.split('\n')[0]}`);
      throw new BrowserError('Chrome could not start on this server. Use the image with the browser (see README).', 501);
    }
    return browser;
  }

  async function closeBrowserIfIdle() {
    if (!sessions.size && !reads && browser) { const b = browser; browser = null; await b.close().catch(() => {}); }
  }

  /**
   * Opens one data address (About You's storefront API only) in Chrome as a visitor's browser would and
   * returns what came back. Own short-lived window, no shared cookies with anyone's browsing.
   * @returns {Promise<{status:number, body:string}>}
   */
  async function readData(url) {
    let u;
    try { u = new URL(url); } catch { throw new BrowserError('Not a valid address'); }
    const ok = (u.protocol === 'https:' && dataHosts.includes(u.hostname)) || extraHosts.includes(u.hostname);
    if (!ok) throw new BrowserError('The server Chrome only reads data from About You');
    reads++;
    let context = null;
    try {
      const b = await ensureBrowser();
      context = await b.newContext({ userAgent: USER_AGENT, locale: 'nl-BE', timezoneId: 'Europe/Brussels' });
      const page = await context.newPage();
      const res = await page.goto(u.href, { waitUntil: 'domcontentloaded', timeout: 20000 });
      if (!res) throw new BrowserError('About You did not answer the server Chrome', 502);
      return { status: res.status(), body: await res.text() };
    } finally {
      reads--;
      await context?.close().catch(() => {});
      await closeBrowserIfIdle();
    }
  }

  async function session(userId) {
    let s = sessions.get(userId);
    if (s) { touch(userId); return s; }
    await ensureBrowser();
    const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: USER_AGENT, locale: 'nl-BE', timezoneId: 'Europe/Brussels' });
    s = { context, page: null, timer: null, blocked: null };
    // Every request: pages of the shops only in the main frame, never a private address anywhere.
    await context.route('**/*', (route) => {
      const req = route.request();
      let host = '';
      try { host = new URL(req.url()).hostname; } catch { return route.abort(); }
      const top = req.isNavigationRequest() && req.frame() === s.page?.mainFrame();
      // 204 = "nothing to show": the browser stays on the page it was on.
      if (top && !allowed(req.url())) { s.blocked = req.url(); return route.fulfill({ status: 204, body: '' }); }
      if (isPrivateHost(host) && !extraHosts.includes(host)) return route.abort();
      return route.continue();
    });
    s.page = await context.newPage();
    // Links that want a new tab stay in the one picture.
    context.on('page', (p) => { if (p !== s.page) { const u = p.url(); p.close().catch(() => {}); if (allowed(u)) s.page.goto(u).catch(() => {}); } });
    sessions.set(userId, s);
    touch(userId);
    return s;
  }

  async function close(userId) {
    const s = sessions.get(userId);
    if (!s) return;
    sessions.delete(userId);
    clearTimeoutImpl(s.timer);
    await s.context.close().catch(() => {});
    await closeBrowserIfIdle();
  }

  async function state(userId) {
    const s = sessions.get(userId);
    if (!s) return { open: false };
    const blocked = s.blocked;
    s.blocked = null;
    return { open: true, url: s.page.url(), title: await s.page.title().catch(() => ''), blocked: blocked ? 'That link leaves the shops, so it was not opened.' : undefined };
  }

  return {
    available,
    allowed,
    shops: (cc = 'be') => shops.map((s) => ({ key: s.key, name: s.name, url: s.start[cc] || Object.values(s.start)[0] })),
    async open(userId, url) {
      if (!allowed(url)) throw new BrowserError('The in-app browser only opens the configured shops');
      const s = await session(userId);
      try {
        await s.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      } catch (e) {
        log.warn(`[browser] ${e.message.split('\n')[0]}`);
        throw new BrowserError('The shop did not load. It may be blocking this browser; use the share link instead.', 502);
      }
      return state(userId);
    },
    /** One action from the person: click, scroll, type, key, back. Coordinates are in viewport points. */
    async input(userId, ev) {
      const s = sessions.get(userId);
      if (!s) throw new BrowserError('The in-app browser is not open', 409);
      touch(userId);
      const p = s.page;
      const num = (v, max) => Math.max(0, Math.min(max, Number(v) || 0));
      if (ev.type === 'click') await p.mouse.click(num(ev.x, VIEWPORT.width), num(ev.y, VIEWPORT.height));
      else if (ev.type === 'scroll') await p.mouse.wheel(0, Math.max(-3000, Math.min(3000, Number(ev.dy) || 0)));
      else if (ev.type === 'type') await p.keyboard.type(String(ev.text || '').slice(0, 200));
      else if (ev.type === 'key' && ['Enter', 'Backspace', 'Escape', 'Tab'].includes(ev.key)) await p.keyboard.press(ev.key);
      else if (ev.type === 'back') await p.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      else throw new BrowserError('Unknown action');
      // Answer at once: the picture is refreshed several times a second and shows the page as it loads.
      // Only "back" and a short pause for a click's navigation to start are waited for.
      await new Promise((r) => setTimeout(r, ev.type === 'scroll' || ev.type === 'type' ? 30 : 120));
      return state(userId);
    },
    async screenshot(userId) {
      const s = sessions.get(userId);
      if (!s) throw new BrowserError('The in-app browser is not open', 409);
      return s.page.screenshot({ type: 'jpeg', quality: 55, animations: 'allow', caret: 'initial' });
    },
    state,
    close,
    readData,
    /** For tests: the page of a user's session. */
    pageOf: (userId) => sessions.get(userId)?.page ?? null,
    viewport: VIEWPORT,
    async shutdown() { for (const id of [...sessions.keys()]) await close(id); },
  };
}
