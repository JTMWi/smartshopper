// Search links for the other shops. Zalando and De Bijenkorf refuse automated
// search pages and About You builds its results in the browser, so the server
// cannot read results itself. Instead it builds the shop's own search page
// for this item, Dorina opens it, finds the garment and shares the product
// link back, where the normal "same item?" comparison takes over.
import { nameTokens } from './match.js';

const SHOPS = [
  { key: 'zalando', name: 'Zalando', match: /zalando\./, paths: { be: 'zalando.be/catalogus/?q=', nl: 'zalando.nl/catalogus/?q=', fr: 'zalando.fr/catalogue/?q=', de: 'zalando.de/katalog/?q=' } },
  { key: 'aboutyou', name: 'About You', match: /aboutyou\./, paths: { be: 'aboutyou.be/zoeken?term=', nl: 'aboutyou.nl/zoeken?term=', fr: 'aboutyou.fr/recherche?term=', de: 'aboutyou.de/suche?term=' } },
  { key: 'bijenkorf', name: 'De Bijenkorf', match: /debijenkorf\./, paths: { be: 'debijenkorf.be/search?q=', nl: 'debijenkorf.nl/search?q=' } },
];

export const COUNTRIES = ['be', 'nl', 'fr', 'de'];

/** The country of the shops already watched (zalando.nl -> nl), else the fallback. */
export function countryOf(offers, fallback = 'be') {
  for (const o of offers || []) {
    const tld = String(o.shop || '').split('.').pop();
    if (COUNTRIES.includes(tld)) return tld;
  }
  return COUNTRIES.includes(fallback) ? fallback : 'be';
}

/** Brand plus the model words, without colour, size or filler: what a shop search understands. */
export function searchQuery(item) {
  const model = [...nameTokens(item.name, item.brand, item.color)].slice(0, 5);
  return [item.brand, ...model].filter(Boolean).join(' ').trim();
}

/**
 * @param {{brand?:string,name:string,color?:string,offers?:Array<{shop:string}>}} item
 * @returns {Array<{key:string,name:string,url:string,query:string}>} one link per shop not yet watched
 */
export function searchLinks(item, { fallbackCountry = 'be' } = {}) {
  const query = searchQuery(item);
  if (!query) return [];
  const country = countryOf(item.offers, fallbackCountry);
  const watched = (item.offers || []).map((o) => String(o.shop || ''));
  const out = [];
  for (const s of SHOPS) {
    if (watched.some((w) => s.match.test(w))) continue;
    const path = s.paths[country] || Object.values(s.paths)[0];
    out.push({ key: s.key, name: s.name, query, url: `https://www.${path}${encodeURIComponent(query)}` });
  }
  return out;
}
