import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteBrowser, DEFAULT_SHOPS } from '../lib/remote-browser.js';

// A stand-in for Playwright's chromium that records what the browser was asked to do.
function fakeChromium() {
  const log = [];
  let routeHandler = null;
  const mainFrame = {};
  const page = {
    _url: 'about:blank',
    url() { return this._url; },
    title: async () => 'Shop',
    mainFrame: () => mainFrame,
    goto: async function (u) { log.push(['goto', u]); this._url = u; return { status: () => 200, text: async () => '{"ok":true}' }; },
    goBack: async () => { log.push(['back']); },
    waitForLoadState: async () => {},
    screenshot: async (o) => { log.push(['shot', o]); return Buffer.from('jpeg'); },
    mouse: { click: async (x, y) => log.push(['click', x, y]), wheel: async (dx, dy) => log.push(['wheel', dy]) },
    keyboard: { type: async (t) => log.push(['type', t]), press: async (k) => log.push(['press', k]) },
  };
  const context = {
    opts: null,
    route: async (_p, h) => { routeHandler = h; },
    newPage: async () => page,
    on: () => {},
    close: async () => log.push(['context.close']),
  };
  const browser = { newContext: async (o) => { context.opts = o; return context; }, close: async () => log.push(['browser.close']) };
  const chromium = { launch: async (o) => { log.push(['launch', o]); return browser; } };
  const request = (url, { nav = false, frame = mainFrame } = {}) => {
    let verdict = null;
    routeHandler({ request: () => ({ url: () => url, isNavigationRequest: () => nav, frame: () => frame }), abort: () => { verdict = 'abort'; }, fulfill: (o) => { verdict = `fulfill ${o.status}`; }, continue: () => { verdict = 'continue'; } });
    return verdict;
  };
  return { chromium, log, context, page, request };
}
const quiet = { warn() {}, error() {}, info() {} };
const make = (f, extra = {}) => createRemoteBrowser({ loadChromium: async () => f.chromium, log: quiet, setTimeoutImpl: () => ({ unref() {} }), clearTimeoutImpl: () => {}, ...extra });

test('only the configured shops can be opened, over https', async () => {
  const rb = make(fakeChromium());
  for (const ok of ['https://www.zalando.be/x', 'https://en.zalando.de/', 'https://www.aboutyou.nl/p/a/b-1', 'https://www.debijenkorf.be/', 'https://www.asos.com/nl/', 'https://www.amazon.com.be/dp/1', 'https://www.amazon.de/']) assert.equal(rb.allowed(ok), true, ok);
  for (const no of ['http://www.zalando.be/', 'https://zalando.be.evil.example/', 'https://evilzalando.be/', 'https://192.168.1.9/', 'http://localhost:3000/', 'file:///etc/passwd', 'javascript:alert(1)', 'https://www.amazon.com/', 'nonsense']) assert.equal(rb.allowed(no), false, no);
  await assert.rejects(rb.open(1, 'https://example.com/'), /only opens the configured shops/);
});

test('the shop list has five shops with a start page for the country', () => {
  const rb = make(fakeChromium());
  assert.deepEqual(rb.shops('nl').map((s) => s.key), ['zalando', 'aboutyou', 'bijenkorf', 'asos', 'amazon']);
  assert.equal(rb.shops('nl')[0].url, 'https://www.zalando.nl/');
  assert.equal(rb.shops('fr').find((s) => s.key === 'bijenkorf').url, 'https://www.debijenkorf.be/');
  assert.equal(DEFAULT_SHOPS.length, 5);
});

test('open starts one phone-sized Chrome per user and reports where it is', async () => {
  const f = fakeChromium();
  const rb = make(f);
  const st = await rb.open(1, 'https://www.zalando.be/');
  assert.deepEqual(st, { open: true, url: 'https://www.zalando.be/', title: 'Shop', blocked: undefined });
  assert.equal(f.context.opts.locale, 'nl-BE');
  assert.equal(f.context.opts.viewport.width, 390);
  assert.doesNotMatch(f.context.opts.userAgent, /Headless/);
  await rb.open(1, 'https://www.aboutyou.be/');
  assert.equal(f.log.filter((l) => l[0] === 'launch').length, 1);
  assert.deepEqual(await rb.state(2), { open: false });
});

test('requests: leaving the shops in the main frame is blocked and reported; private addresses never load', async () => {
  const f = fakeChromium();
  const rb = make(f);
  await rb.open(1, 'https://www.zalando.be/');
  assert.equal(f.request('https://www.zalando.be/next', { nav: true }), 'continue');
  assert.equal(f.request('https://cdn.example.com/a.js'), 'continue');
  assert.equal(f.request('https://ads.example.com/frame', { nav: true, frame: {} }), 'continue', 'an embedded frame may load public pages');
  assert.equal(f.request('http://192.168.1.9/admin'), 'abort');
  assert.equal(f.request('http://localhost:3000/api/items'), 'abort');
  assert.equal(f.request('http://[::1]/'), 'abort');
  assert.equal(f.request('https://example.com/', { nav: true }), 'fulfill 204');
  assert.match((await rb.state(1)).blocked, /leaves the shops/);
  assert.equal((await rb.state(1)).blocked, undefined, 'reported once');
});

test('input passes on one action at a time, clamped to the picture', async () => {
  const f = fakeChromium();
  const rb = make(f);
  await assert.rejects(rb.input(1, { type: 'click', x: 1, y: 1 }), /not open/);
  await rb.open(1, 'https://www.zalando.be/');
  await rb.input(1, { type: 'click', x: 100.5, y: 99999 });
  await rb.input(1, { type: 'scroll', dy: 1e9 });
  await rb.input(1, { type: 'type', text: 'x'.repeat(500) });
  await rb.input(1, { type: 'key', key: 'Enter' });
  await rb.input(1, { type: 'back' });
  await assert.rejects(rb.input(1, { type: 'key', key: 'F12' }), /Unknown action/);
  await assert.rejects(rb.input(1, { type: 'eval', code: '1' }), /Unknown action/);
  const acts = f.log.filter((l) => ['click', 'wheel', 'type', 'press', 'back'].includes(l[0]));
  assert.deepEqual(acts[0], ['click', 100.5, 760]);
  assert.deepEqual(acts[1], ['wheel', 3000]);
  assert.equal(acts[2][1].length, 200);
  assert.deepEqual(acts[3], ['press', 'Enter']);
  assert.deepEqual(acts[4], ['back']);
});

test('screenshot is a JPEG of the open page; close ends the browser when nobody is left', async () => {
  const f = fakeChromium();
  const rb = make(f);
  await assert.rejects(rb.screenshot(1), /not open/);
  await rb.open(1, 'https://www.zalando.be/');
  assert.equal((await rb.screenshot(1)).toString(), 'jpeg');
  await rb.close(1);
  assert.deepEqual(f.log.slice(-2), [['context.close'], ['browser.close']]);
  assert.deepEqual(await rb.state(1), { open: false });
});

test('a server without Chrome says so instead of failing', async () => {
  const rb = createRemoteBrowser({ loadChromium: async () => { throw new Error('not installed'); }, log: quiet });
  assert.equal(await rb.available(), false);
  await assert.rejects(rb.open(1, 'https://www.zalando.be/'), (e) => e.status === 501 && /not installed/.test(e.message));
});

test('a shop that does not load is explained', async () => {
  const f = fakeChromium();
  f.page.goto = async () => { throw new Error('net::ERR_FAILED\nat stack'); };
  const rb = make(f);
  await assert.rejects(rb.open(1, 'https://www.zalando.be/'), (e) => e.status === 502 && /did not load/.test(e.message));
});

test('readData opens only About You\'s data address, in its own window, and closes Chrome when nobody browses', async () => {
  const f = fakeChromium();
  const rb = make(f);
  for (const no of ['https://www.aboutyou.be/p/a/b-1', 'https://example.com/v1/products', 'http://api-cloud.aboutyou.de/v1/products', 'http://192.168.1.9/', 'nonsense']) {
    await assert.rejects(rb.readData(no), /only reads data from About You|Not a valid address/, no);
  }
  assert.equal(f.log.length, 0);
  const r = await rb.readData('https://api-cloud.aboutyou.de/v1/products/5?shopId=558');
  assert.deepEqual(r, { status: 200, body: '{"ok":true}' });
  assert.deepEqual(f.log.map((l) => l[0]), ['launch', 'goto', 'context.close', 'browser.close']);
  // While someone browses, a data read leaves their Chrome running.
  await rb.open(1, 'https://www.zalando.be/');
  f.log.length = 0;
  await rb.readData('https://api-cloud.aboutyou.de/v1/products/5?shopId=558');
  assert.equal(f.log.some((l) => l[0] === 'browser.close'), false);
  assert.equal((await rb.state(1)).open, true);
});
