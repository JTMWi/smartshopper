import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAboutYouUrl, productUrl, slug, findByEan, searchTerm, getProduct, toCandidate } from '../lib/aboutyou.js';
import { findCandidates } from '../lib/finder.js';
import { lookup, checkItem } from '../lib/checker.js';
import { openMemoryDb } from '../lib/db.js';

const entity = (id, name, brand, color, extra = {}) => ({
  id, isSoldOut: false, isActive: true, images: [{ url: `https://cdn.example/${id}.jpg` }],
  attributes: { name: { values: { label: name } }, brand: { values: { label: brand } }, color: { values: [{ label: color }] } }, ...extra,
});
const variant = (size, ean, withTax, quantity = 3) => ({ id: 1, referenceKey: `ref-${size}`, price: { withTax, currencyCode: 'EUR' }, stock: { quantity }, attributes: { size: { values: { label: size } }, ean: { values: { label: ean } } } });

function apiFetch(routes, seen = []) {
  return async (url) => {
    seen.push(url);
    const u = new URL(url);
    for (const [test, body] of routes) if (test(u)) return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{}', { status: 404 });
  };
}

test('About You links are recognised per country, anything else is not', () => {
  assert.deepEqual(parseAboutYouUrl('https://www.aboutyou.be/p/adidas-originals/sportschoen-samba-og-32697381'), { cc: 'be', id: 32697381 });
  assert.deepEqual(parseAboutYouUrl('https://aboutyou.nl/p/x/y-1'), { cc: 'nl', id: 1 });
  assert.equal(parseAboutYouUrl('https://www.aboutyou.com/p/x/y-1'), null);
  assert.equal(parseAboutYouUrl('https://www.aboutyou.nl/zoeken?term=x'), null);
  assert.equal(parseAboutYouUrl('https://www.zalando.be/p/x/y-1'), null);
  assert.equal(parseAboutYouUrl('nonsense'), null);
});

test('candidate pages are built from brand, name and id', () => {
  assert.equal(slug("Sportschoen 'Samba OG'"), 'sportschoen-samba-og');
  assert.equal(productUrl('be', 'ADIDAS ORIGINALS', "Sportschoen 'Samba OG'", 32697381), 'https://www.aboutyou.be/p/adidas-originals/sportschoen-samba-og-32697381');
  const c = toCandidate(entity(7, 'Jurk', 'Swing', 'Groen'), 'nl');
  assert.equal(c.url, 'https://www.aboutyou.nl/p/swing/jurk-7');
  assert.equal(c.color, 'Groen');
});

test('findByEan asks the shop of the right country with the barcode and reads the candidates', async () => {
  const seen = [];
  const fetchImpl = apiFetch([[(u) => u.pathname === '/v1/products', { entities: [entity(1, 'Cocktailjurk', 'Swing', 'Groen')] }]], seen);
  const found = await findByEan('4064901341871', 'be', { fetchImpl });
  assert.equal(found.length, 1);
  const u = new URL(seen[0]);
  assert.equal(u.searchParams.get('shopId'), '558');
  assert.equal(u.searchParams.get('filters[ean]'), '4064901341871');
  await assert.rejects(findByEan('1', 'xx', { fetchImpl }), /not supported/);
  await assert.rejects(searchTerm('x', 'nl', { fetchImpl: async () => new Response('no', { status: 503 }) }), /HTTP 503/);
  await assert.rejects(searchTerm('x', 'nl', { fetchImpl: async () => { throw new Error('offline'); } }), /Could not reach About You/);
});

test('getProduct returns sizes, barcodes, euro prices and stock in the shape the checker uses', async () => {
  const fetchImpl = apiFetch([[(u) => u.pathname === '/v1/products/55', { ...entity(55, 'Jurk', 'Swing', 'Groen'), variants: [variant('36', '4064901341871', 16999), variant('38', '4064901341872', 15999, 0)] }]]);
  const p = await getProduct(55, 'nl', { fetchImpl });
  assert.equal(p.variants.length, 2);
  assert.deepEqual(p.variants[0], { size: '36', sku: 'ref-36', gtin: '4064901341871', price: 169.99, currency: 'EUR', available: true, url: null });
  assert.equal(p.variants[1].available, false);
  const decimals = apiFetch([[() => true, { ...entity(55, 'Jurk', 'Swing', 'Groen'), variants: [variant('36', '1', 169.99)] }]]);
  assert.equal((await getProduct(55, 'nl', { fetchImpl: decimals })).variants[0].price, 169.99);
  const inactive = apiFetch([[() => true, { ...entity(55, 'Jurk', 'Swing', 'Groen', { isActive: false }), variants: [variant('36', '1', 1000)] }]]);
  assert.equal((await getProduct(55, 'nl', { fetchImpl: inactive })).variants[0].available, false);
  const empty = apiFetch([[() => true, { ...entity(55, 'Jurk', 'Swing', 'Groen'), variants: [] }]]);
  await assert.rejects(getProduct(55, 'nl', { fetchImpl: empty }), /no sizes/);
});

test('lookup reads About You links through the API, without fetching the page', async () => {
  const seen = [];
  const fetchImpl = apiFetch([[(u) => u.pathname === '/v1/products/55', { ...entity(55, 'Cocktailjurk', 'Swing', 'Groen'), variants: [variant('36', '4064901341871', 16999)] }]], seen);
  const { product, variant: v } = await lookup('https://www.aboutyou.be/p/swing/cocktailjurk-55', '36', { fetchImpl });
  assert.equal(product.name, 'Cocktailjurk');
  assert.equal(v.price, 169.99);
  assert.ok(seen.every((u) => u.startsWith('https://api-cloud.aboutyou.de/')));
  await assert.rejects(lookup('https://www.aboutyou.be/p/swing/cocktailjurk-55', '99', { fetchImpl }), /Size "99" not found/);
  await assert.rejects(lookup('https://www.aboutyou.be/p/swing/cocktailjurk-56', null, { fetchImpl }), /Is it a product page/);
});

test('a daily check of an About You offer alerts from the API price', async () => {
  const db = openMemoryDb();
  const id = db.insertItem({ url: 'https://www.aboutyou.be/p/swing/cocktailjurk-55', shop: 'aboutyou.be', name: 'Cocktailjurk', size: '36', targetPrice: 150, referencePrice: 179.99, gtin: '4064901341871' });
  const fetchImpl = apiFetch([[() => true, { ...entity(55, 'Cocktailjurk', 'Swing', 'Groen'), variants: [variant('36', '4064901341871', 14999)] }]]);
  const sent = [];
  const r = await checkItem(db, db.getItem(id), { notifier: { send: async (m) => sent.push(m) }, fetchOpts: { fetchImpl }, log: { warn() {}, error() {}, info() {} } });
  assert.equal(r.alerted, true);
  assert.equal(sent[0].url, 'https://www.aboutyou.be/p/swing/cocktailjurk-55');
});

// ---- the finder ----
const zalandoItem = (extra = {}) => ({
  id: 1, brand: 'Swing', name: 'Cocktailjurk - green', color: 'green', size: '36',
  offers: [{ id: 1, shop: 'zalando.be', size: '36', gtin: '4064901341871' }], ...extra,
});

test('finder: a barcode hit is certain and is the only thing shown', async () => {
  const fetchImpl = apiFetch([[(u) => u.searchParams.has('filters[ean]'), { entities: [entity(9, "Cocktailjurk 'Swing'", 'Swing', 'Groen')] }]]);
  const { candidates } = await findCandidates(zalandoItem(), { api: { fetchImpl } });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].source, 'barcode');
  assert.equal(candidates[0].match.level, 'certain');
  assert.equal(candidates[0].url, 'https://www.aboutyou.be/p/swing/cocktailjurk-swing-9');
});

test('finder: without a barcode hit it falls back to name search and keeps only plausible look-alikes', async () => {
  const fetchImpl = apiFetch([
    [(u) => u.searchParams.has('filters[ean]'), { entities: [] }],
    [(u) => u.searchParams.has('filters[term]'), { entities: [entity(1, 'Cocktailjurk', 'Swing', 'Groen'), entity(2, 'Wollen trui', 'Other', 'Rood'), entity(3, 'Cocktailjurk', 'Swing', 'Zwart')] }],
  ]);
  const { candidates, note } = await findCandidates(zalandoItem(), { api: { fetchImpl } });
  assert.deepEqual(candidates.map((c) => c.id), [1, 3]);
  assert.equal(candidates[0].source, 'name');
  assert.ok(candidates[0].match.score >= candidates[1].match.score);
  assert.match(note, /look-alikes/);
});

test('finder: nothing to do when About You is already watched; country follows the watched shop', async () => {
  const seen = [];
  const fetchImpl = apiFetch([[() => true, { entities: [] }]], seen);
  const have = zalandoItem({ offers: [{ shop: 'aboutyou.nl', gtin: null }] });
  assert.deepEqual((await findCandidates(have, { api: { fetchImpl } })).candidates, []);
  assert.equal(seen.length, 0);
  await findCandidates(zalandoItem({ offers: [{ shop: 'zalando.nl', size: '36', gtin: '1' }] }), { api: { fetchImpl } });
  assert.equal(new URL(seen[0]).searchParams.get('shopId'), '545');
});

test('the API is asked as an ordinary browser would, and a refusal is said plainly', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = init.headers; return { ok: true, status: 200, json: async () => ({ entities: [] }) }; };
  await findByEan('4064901341870', 'be', { fetchImpl });
  assert.match(seen['user-agent'], /Mozilla\/5\.0 .*Chrome/);
  const refused = async () => ({ ok: false, status: 403, json: async () => ({}) });
  await assert.rejects(findByEan('4064901341870', 'be', { fetchImpl: refused }), /About You refused the request from this server \(HTTP 403\)/);
  await assert.rejects(getProduct(5, 'be', { fetchImpl: refused }), /refused the request/);
});

test('odd answers about sizes never crash the reader', async () => {
  for (const variants of [{ a: 1 }, [null], 'x']) {
    await assert.rejects(getProduct(1, 'nl', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ id: 1, attributes: null, images: null, variants }) }) }), /listed no sizes/);
  }
});

test('a refused plain request is asked once more through the server Chrome, when there is one', async () => {
  const refused = async () => ({ ok: false, status: 403, json: async () => ({}) });
  const seen = [];
  const viaBrowser = async (url) => { seen.push(url); return { status: 200, body: JSON.stringify({ entities: [{ id: 9, attributes: { name: { values: { label: 'Shirt Pia' } }, brand: { values: { label: 'Cecil' } } } }] }) }; };
  const found = await findByEan('4064901341870', 'be', { fetchImpl: refused, viaBrowser });
  assert.equal(found[0].name, 'Shirt Pia');
  assert.equal(seen.length, 1);
  assert.match(seen[0], /^https:\/\/api-cloud\.aboutyou\.de\/v1\/products\?shopId=558&filters%5Bean%5D=4064901341870/);
  // A plain request that works never touches the browser.
  const fine = async () => ({ ok: true, status: 200, json: async () => ({ entities: [] }) });
  await findByEan('1', 'be', { fetchImpl: fine, viaBrowser });
  assert.equal(seen.length, 1);
  // Refused there too, or a robot check page instead of data: said plainly, marked as a refusal, nothing more tried.
  await assert.rejects(findByEan('1', 'be', { fetchImpl: refused, viaBrowser: async () => ({ status: 403, body: 'no' }) }), (e) => e.refused === true && /also through its Chrome \(HTTP 403\)/.test(e.message));
  await assert.rejects(findByEan('1', 'be', { fetchImpl: refused, viaBrowser: async () => ({ status: 200, body: '<html>Just a moment</html>' }) }), (e) => e.refused === true && /check for robots/.test(e.message));
  await assert.rejects(findByEan('1', 'be', { fetchImpl: refused, viaBrowser: async () => ({ status: 500, body: '' }) }), (e) => e.refused === false && /HTTP 500/.test(e.message));
  await assert.rejects(findByEan('1', 'be', { fetchImpl: refused, viaBrowser: async () => { throw new Error('Chrome could not start'); } }), /Could not reach About You: Chrome could not start/);
});
