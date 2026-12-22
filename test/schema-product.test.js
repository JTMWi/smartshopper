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
