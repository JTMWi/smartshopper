import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchLinks, searchQuery, countryOf } from '../lib/search-links.js';

const item = { brand: 'Swing', name: 'Cocktailjurk - green', color: 'green', offers: [{ shop: 'zalando.nl' }] };

test('query is brand plus model words, without colour', () => {
  assert.equal(searchQuery(item), 'Swing cocktailjurk');
});

test('links skip shops already watched and follow the country of the watched shops', () => {
  assert.equal(countryOf(item.offers), 'nl');
  const links = searchLinks(item);
  assert.deepEqual(links.map((l) => l.key), ['aboutyou', 'bijenkorf']);
  assert.equal(links[0].url, 'https://www.aboutyou.nl/zoeken?term=Swing%20cocktailjurk');
});

test('unknown country falls back; a country without the shop uses its first known address', () => {
  const links = searchLinks({ ...item, offers: [{ shop: '127.0.0.1' }] }, { fallbackCountry: 'de' });
  assert.match(links.find((l) => l.key === 'zalando').url, /zalando\.de\/katalog/);
  assert.match(links.find((l) => l.key === 'bijenkorf').url, /debijenkorf\.be/);
});
