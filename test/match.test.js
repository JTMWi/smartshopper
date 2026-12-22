import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareItems, colourKey, nameTokens } from '../lib/match.js';

const dress = { brand: 'Swing', name: 'Cocktailjurk - green', color: 'green', gtins: ['4064901341871'] };

test('the same barcode is certain, whatever the pages call the item', () => {
  const m = compareItems(dress, { brand: 'SWING FASHION', name: 'Totally different words', color: 'Groen', gtin: '4064901341871' });
  assert.equal(m.level, 'certain');
  assert.equal(m.score, 1);
  assert.match(m.same[0], /barcode/);
});

test('without barcodes, brand + name + colour in another language is likely', () => {
  const m = compareItems({ ...dress, gtins: [] }, { brand: 'Swing', name: "Cocktailjurk 'Swing'", color: 'Groen', gtin: null });
  assert.equal(m.level, 'likely');
  assert.ok(m.same.includes('same colour'));
});

test('a different barcode for the same size drops a likely match to possible and says why', () => {
  const m = compareItems(dress, { brand: 'Swing', name: "Cocktailjurk 'Swing'", color: 'Groen', gtin: '9999999999999' });
  assert.equal(m.level, 'possible');
  assert.ok(m.differ.some((d) => /different barcode/.test(d)));
});

test('another brand and another name is unlikely', () => {
  const m = compareItems(dress, { brand: 'JACK & JONES', name: 'Tapered Jeans', color: 'blauw', gtin: null });
  assert.equal(m.level, 'unlikely');
  assert.ok(m.differ.length >= 3);
});

test('same model in another colour is only possible, never likely', () => {
  const m = compareItems({ brand: 'Swing', name: 'Cocktailjurk', color: 'green', gtins: [] }, { brand: 'Swing', name: 'Cocktailjurk', color: 'zwart', gtin: null });
  assert.equal(m.level, 'possible');
  assert.ok(m.differ.some((d) => /colour differs/.test(d)));
});

test('missing colour or brand on one side is neutral, not a mismatch', () => {
  const m = compareItems({ brand: 'Sandro', name: 'Mini jurk met ronde hals - Zwart - 42', color: null, gtins: [] }, { brand: 'Sandro', name: 'Mini jurk met ronde hals', color: 'black', gtin: null });
  assert.equal(m.level, 'likely');
  assert.deepEqual(m.differ, []);
});

test('colour words from the shop languages map to one key', () => {
  assert.equal(colourKey('Zwart'), colourKey('black'));
  assert.equal(colourKey('Noir'), colourKey('Schwarz'));
  assert.equal(colourKey('Grün'), colourKey('groen'));
  assert.equal(colourKey(null), null);
});

test('name tokens drop brand, colour, stop words and the size suffix', () => {
  assert.deepEqual([...nameTokens('Sandro Mini jurk met ronde hals - Zwart - 42', 'Sandro', 'zwart')].sort(), ['hals', 'jurk', 'mini', 'ronde']);
});
