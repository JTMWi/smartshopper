// About You's storefront API (the one its own website uses).
//
// Why: About You product pages are client-rendered shells with no schema.org
// data, so the plain page reader finds nothing. The API gives the product, the
// barcode (EAN) of every size, price and stock, and can be searched by EAN.
// That makes it both the daily price source for About You links and the
// lookup engine for "same barcode at About You" when a Zalando link is shared.
//
// It is undocumented and unofficial: keep calls few (one lookup per barcode at
// link time, one product call per tracked item per day) and treat any failure
// as "this lookup is unavailable", never as a reason to lose an item.
//
// The shape of a product list answer (id, attributes.name/brand/color, images)
// was seen live on 22 Dec 2026. The shape of `variants` (price in cents, stock,
// size and ean attributes) follows the research report and About You's SCAYLE
// platform and has NOT been verified against a live answer yet: run
// `node scripts/probe-aboutyou.js <product-url>` once from the home server.

import { UA } from './fetch-page.js';

export const API_BASE = 'https://api-cloud.aboutyou.de/v1';
export const SHOP_IDS = { nl: 545, be: 558, de: 139, fr: 658 }; // read from each site's page config

const HOST_RE = /^(?:www\.)?aboutyou\.(nl|be|de|fr)$/i;

export class AboutYouError extends Error {
  /** @param {string} message @param {{refused?: boolean}} [o] refused: About You answered, and said no to this server */
  constructor(message, { refused = false } = {}) {
    super(message);
    this.refused = refused;
  }
}

/** https://www.aboutyou.be/p/brand/name-123 -> { cc: 'be', id: 123 }; null for anything else. */
export function parseAboutYouUrl(url) {
  try {
    const u = new URL(url);
    const host = HOST_RE.exec(u.hostname);
    const id = /^\/p\/[^/]+\/[^/]*?-(\d+)\/?$/.exec(u.pathname)?.[1];
    return host && id ? { cc: host[1].toLowerCase(), id: Number(id) } : null;
  } catch {
    return null;
  }
}

const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const slug = (s) => fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';

export function productUrl(cc, brand, name, id) {
  return `https://www.aboutyou.${cc}/p/${slug(brand)}/${slug(name)}-${id}`;
}

/**
 * One GET to the API. A plain request first; if About You refuses that (it turns away requests that do not
 * come from a browser) and the server has its Chrome (`viaBrowser`), the same address is opened in that Chrome
 * once. Nothing else is tried: a second refusal is reported as it is.
 */
async function getJson(path, params, { fetchImpl = fetch, apiBase = API_BASE, timeoutMs = 15000, viaBrowser } = {}) {
  const u = new URL(apiBase + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const refusal = (status) => status === 403 || status === 429;
  try {
    const res = await fetchImpl(u.href, { signal: ctrl.signal, headers: { 'user-agent': UA, accept: 'application/json', 'accept-language': 'nl-BE,nl;q=0.9,en;q=0.7' } });
    if (refusal(res.status)) {
      if (!viaBrowser) throw new AboutYouError(`About You refused the request from this server (HTTP ${res.status})`, { refused: true });
      const again = await viaBrowser(u.href);
      if (refusal(again.status)) throw new AboutYouError(`About You refused the request from this server, also through its Chrome (HTTP ${again.status})`, { refused: true });
      if (again.status < 200 || again.status >= 300) throw new AboutYouError(`About You answered HTTP ${again.status}`);
      try { return JSON.parse(again.body); } catch { throw new AboutYouError('About You showed a page instead of data, probably a check for robots', { refused: true }); }
    }
    if (!res.ok) throw new AboutYouError(`About You answered HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    if (e instanceof AboutYouError) throw e;
    throw new AboutYouError(e.name === 'AbortError' ? 'About You did not answer in time' : `Could not reach About You: ${e.message}`);
  } finally {
    clearTimeout(timer);
  }
}

const label = (a) => {
  const v = a?.values;
  const one = Array.isArray(v) ? v.map((x) => x.label).filter(Boolean).join(' / ') : v?.label;
  return one || null;
};

/** A product list entry becomes a candidate with its page address. */
export function toCandidate(entity, cc) {
  const name = label(entity.attributes?.name);
  const brand = label(entity.attributes?.brand);
  return {
    id: entity.id,
    cc,
    name: name || 'Unnamed item',
    brand,
    color: label(entity.attributes?.color),
    image: entity.images?.[0]?.url || null,
    url: productUrl(cc, brand, name, entity.id),
    soldOut: entity.isSoldOut === true,
  };
}

function shopId(cc) {
  const id = SHOP_IDS[cc];
  if (!id) throw new AboutYouError(`About You in "${cc}" is not supported`);
  return id;
}

const LIST_WITH = 'attributes:key(name|brand|color)';

/** Products that have a variant with this barcode. The filter does the matching on About You's side. */
export async function findByEan(ean, cc, opts = {}) {
  const data = await getJson('/products', { shopId: shopId(cc), 'filters[ean]': ean, with: LIST_WITH, perPage: 5 }, opts);
  return (data.entities || []).map((e) => toCandidate(e, cc));
}

export async function searchTerm(term, cc, opts = {}) {
  const data = await getJson('/products', { shopId: shopId(cc), 'filters[term]': term, with: LIST_WITH, perPage: 10 }, opts);
  return (data.entities || []).map((e) => toCandidate(e, cc));
}

function cents(price) {
  const n = price?.withTax ?? price?.value ?? null;
  if (n == null || !Number.isFinite(Number(n))) return null;
  // SCAYLE sends integer cents; a decimal means the amount is already in euros.
  return Number.isInteger(Number(n)) ? Number(n) / 100 : Number(n);
}

/** One product with every size, in the shape the page reader returns, so the checker needs no special case. */
export async function getProduct(id, cc, opts = {}) {
  const e = await getJson(`/products/${id}`, { shopId: shopId(cc), with: 'attributes,variants,variants.attributes' }, opts);
  if (!e || e.id == null) throw new AboutYouError('About You has no such product');
  const cand = toCandidate(e, cc);
  const variants = (Array.isArray(e.variants) ? e.variants : []).filter((v) => v && typeof v === 'object').map((v) => {
    const stock = v.stock || {};
    const inStock = e.isActive !== false && (Number(stock.quantity) > 0 || stock.isSellableWithoutStock === true);
    return {
      size: label(v.attributes?.size) || label(v.attributes?.vendorSize) || null,
      sku: v.referenceKey || (v.id != null ? String(v.id) : null),
      gtin: label(v.attributes?.ean) || v.attributes?.ean?.values?.value || null,
      price: cents(v.price),
      currency: v.price?.currencyCode || 'EUR',
      available: inStock,
      url: null,
    };
  });
  if (!variants.length) throw new AboutYouError('About You listed no sizes for this product');
  return { name: cand.name, brand: cand.brand, image: cand.image, color: cand.color, url: cand.url, variants };
}
