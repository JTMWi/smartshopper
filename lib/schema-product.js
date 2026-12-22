// Reads schema.org product data out of a shop page's HTML and returns one
// plain shape whatever the shop's flavour:
//   Zalando / About You: ProductGroup with hasVariant[] (one Offer per size)
//   ASOS:                Product with offers[] (one Offer per SKU)
//   De Bijenkorf:        Product with a single Offer (one size per URL)
//
// Returns null when the page carries no product data.

const LD_RE = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;

export function extractJsonLd(html) {
  const blocks = [];
  for (const m of html.matchAll(LD_RE)) {
    const raw = m[1].trim();
    if (!raw) continue;
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      // Some shops embed HTML comments or trailing commas; skip the block.
    }
  }
  return blocks.flatMap((b) => (Array.isArray(b) ? b : b && b['@graph'] ? b['@graph'] : [b])).filter(Boolean);
}

function typeOf(node) {
  const t = node && node['@type'];
  return Array.isArray(t) ? t.join(',') : String(t || '');
}

function num(v) {
  if (v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function text(v) {
  if (v == null) return null;
  if (typeof v === 'string') return v.trim() || null;
  if (typeof v === 'object') return text(v.name || v['@value']);
  return String(v);
}

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

function isAvailable(offer) {
  const a = String(offer?.availability || '').toLowerCase();
  if (!a) return true; // no availability field: assume sellable
  return /instock|limitedavailability|preorder|onlineonly|instoreonly/.test(a);
}

function offerToVariant(offer, fallback = {}) {
  const item = offer.itemOffered || {};
  return {
    size: text(fallback.size ?? item.size ?? offer.size) || null,
    sku: text(item.sku ?? offer.sku ?? fallback.sku) || null,
    gtin: text(offer.gtin13 ?? offer.gtin ?? offer.gtin14 ?? item.gtin13 ?? item.gtin ?? fallback.gtin) || null,
    price: num(offer.price ?? offer.lowPrice ?? offer.priceSpecification?.price),
    currency: text(offer.priceCurrency ?? offer.priceSpecification?.priceCurrency) || 'EUR',
    available: isAvailable(offer),
    url: text(offer.url) || null,
  };
}

/**
 * @param {string} html
 * @param {string} pageUrl
 * @returns {{name:string, brand:string|null, image:string|null, url:string, color:string|null, variants:Array}|null}
 */
export function parseProduct(html, pageUrl) {
  const nodes = extractJsonLd(html);
  const group = nodes.find((n) => /ProductGroup/.test(typeOf(n)));
  const product = nodes.find((n) => /^Product$|,Product|Product,/.test(typeOf(n)) && !/ProductGroup/.test(typeOf(n)));
  const root = group || product;
  if (!root) return null;

  const base = {
    name: text(root.name) || 'Unnamed item',
    brand: text(root.brand) || null,
    image: text(first(root.image)) || null,
    color: text(root.color) || null,
    url: text(root.url) || pageUrl,
    variants: [],
  };

  // One entry per size: Zalando hangs them on a ProductGroup, De Bijenkorf on a Product.
  const perSize = Array.isArray(root.hasVariant) ? root.hasVariant.filter((v) => v && typeof v === 'object') : [];
  for (const v of perSize) {
    const offer = first(v.offers);
    if (!offer || typeof offer !== 'object') continue;
    base.variants.push(offerToVariant(offer, { size: v.size, sku: v.sku, gtin: v.gtin13 ?? v.gtin ?? v.gtin14 }));
  }
  if (!base.variants.length && root.offers) {
    const offers = Array.isArray(root.offers) ? root.offers : root.offers.offers && Array.isArray(root.offers.offers) ? root.offers.offers : [root.offers];
    for (const offer of offers) {
      if (!offer || typeof offer !== 'object') continue;
      base.variants.push(offerToVariant(offer, { size: root.size, sku: root.sku, gtin: root.gtin13 ?? root.gtin ?? root.gtin14 }));
    }
    // De Bijenkorf puts the size at the end of the name ("… - Zwart - 42").
    if (base.variants.length === 1 && !base.variants[0].size) {
      const m = base.name.match(/ - ([^-]+)$/);
      if (m && m[1].trim().length <= 10) base.variants[0].size = m[1].trim();
    }
  }

  if (base.variants.length === 0) return null;
  return base;
}

/** Pick the variant the user wants to watch. No size = cheapest available, else cheapest. */
export function pickVariant(variants, size) {
  if (!variants?.length) return null;
  if (size) {
    const want = norm(size);
    const exact = variants.find((v) => norm(v.size) === want);
    if (exact) return exact;
    const loose = variants.find((v) => norm(v.size).includes(want) || want.includes(norm(v.size)));
    if (loose) return loose;
    return null;
  }
  const priced = variants.filter((v) => v.price != null);
  const avail = priced.filter((v) => v.available);
  const pool = avail.length ? avail : priced;
  return pool.sort((a, b) => a.price - b.price)[0] || null;
}

function norm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '');
}
