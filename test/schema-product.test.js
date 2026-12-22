import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProduct, pickVariant, extractJsonLd } from '../lib/schema-product.js';
import { zalandoPage, aboutYouPage, asosPage, bijenkorfPage, noProductPage } from './fixtures/pages.js';

test('Zalando: ProductGroup with one offer per size', () => {
  const p = parseProduct(zalandoPage({ outOfStock: ['36'] }), 'https://www.zalando.be/x.html');
  assert.equal(p.brand, 'Swing');
  assert.equal(p.name, 'Cocktailjurk - green');
  assert.equal(p.variants.length, 3);
  assert.deepEqual(p.variants.map((v) => v.size), ['34', '36', '38']);
  assert.equal(p.variants[0].price, 179.99);
  assert.equal(p.variants[0].gtin, '4064901341870');
  assert.equal(p.variants[1].available, false);
  assert.equal(pickVariant(p.variants, '36').size, '36');
  assert.equal(pickVariant(p.variants, '38').available, true);
  assert.equal(pickVariant(p.variants, '44'), null);
});

test('About You: ProductGroup inside an array, offers carry gtin and sku', () => {
  const p = parseProduct(aboutYouPage(), 'https://www.aboutyou.be/p/x');
  assert.equal(p.brand, 'JACK & JONES');
  assert.equal(p.variants.length, 2);
  assert.equal(p.variants[0].size, '27 x 30');
  assert.equal(p.variants[0].gtin, '5715831006156');
  assert.equal(p.variants[0].available, false);
  // no size given: cheapest available wins over the cheaper-but-sold-out one
  assert.equal(pickVariant(p.variants, null).size, '28 x 30');
  // loose size match ignores spaces
  assert.equal(pickVariant(p.variants, '28x30').size, '28 x 30');
});

test('ASOS: Product with an offers array, no size label', () => {
  const p = parseProduct(asosPage(), 'https://www.asos.com/nl/x/prd/1');
  assert.equal(p.brand, 'ASOS DESIGN');
  assert.equal(p.variants.length, 3);
  assert.equal(p.variants[0].sku, '159051041');
  assert.equal(p.variants[0].size, null);
  assert.equal(pickVariant(p.variants, null).price, 63.99);
});

test('De Bijenkorf: single Offer, size taken from the name', () => {
  const p = parseProduct(bijenkorfPage(), 'https://www.debijenkorf.be/d/x');
  assert.equal(p.brand, 'Sandro');
  assert.equal(p.variants.length, 1);
  assert.equal(p.variants[0].size, '42');
  assert.equal(p.variants[0].price, 265);
  assert.equal(p.variants[0].available, true);
});

test('a page without product data returns null', () => {
  assert.equal(parseProduct(noProductPage, 'https://shop.example/'), null);
  assert.deepEqual(extractJsonLd(noProductPage), []);
});

test('broken JSON-LD blocks are skipped, good ones kept', () => {
  const html = `<script type="application/ld+json">{not json</script>${bijenkorfPage()}`;
  assert.equal(parseProduct(html, 'u').variants.length, 1);
});

const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`;

test('De Bijenkorf flavour: a Product with one entry per size in hasVariant', () => {
  const p = parseProduct(ld({
    '@type': 'Product', name: 'Sandro Mini jurk', brand: { name: 'Sandro' }, color: 'Zwart', sku: '240301572000000', size: '38',
    offers: { '@type': 'Offer', price: 265, priceCurrency: 'EUR', availability: 'https://schema.org/InStock' },
    hasVariant: ['36', '38', '40'].map((size, i) => ({
      '@type': 'Product', size, sku: `24030157200000${i}`,
      offers: { '@type': 'Offer', price: 265 - i, priceCurrency: 'EUR', availability: i === 2 ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock' },
    })),
  }), 'https://www.debijenkorf.be/d/x');
  assert.deepEqual(p.variants.map((v) => v.size), ['36', '38', '40']);
  assert.equal(pickVariant(p.variants, '40').available, false);
  assert.equal(pickVariant(p.variants, '38').price, 264);
  assert.equal(p.variants[0].gtin, null);
});

test('hasVariant without prices falls back to the page\'s own offer', () => {
  const p = parseProduct(ld({ '@type': 'Product', name: 'Jurk', size: '38', offers: { price: 99 }, hasVariant: [{ '@type': 'Product', size: '36' }] }), 'https://x/p');
  assert.equal(p.variants.length, 1);
  assert.equal(p.variants[0].price, 99);
});

test('odd product data never crashes the reader', () => {
  const odd = [
    { '@type': 'ProductGroup', name: 'x', hasVariant: [null, 'https://x/1', 7, { offers: { price: 1 } }] },
    { '@type': 'ProductGroup', name: 'x', hasVariant: [null] },
    { '@type': 'Product', name: 5, brand: ['A'], color: ['x'], offers: 'https://x' },
    { '@type': 'Product', name: { name: { name: 3 } }, offers: { price: 1, itemOffered: null, priceSpecification: null } },
    { '@type': 'Product', name: 'x', offers: { offers: [null, 4] } },
    { '@graph': { '@type': 'Product' } },
    'hello', 42, null,
  ];
  for (const o of odd) assert.doesNotThrow(() => parseProduct(ld(o), 'https://x/p'), JSON.stringify(o));
  assert.equal(parseProduct(ld(odd[0]), 'https://x/p').variants.length, 1);
});
