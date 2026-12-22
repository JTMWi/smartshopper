// "Find at other shops": candidates for the same item, shown to Dorina to
// confirm. Only About You can be asked by the server (its storefront API
// answers a barcode query); Zalando and De Bijenkorf stay on search links.
import { findByEan, searchTerm, SHOP_IDS } from './aboutyou.js';
import { compareItems } from './match.js';
import { countryOf, searchQuery } from './search-links.js';

const hasAboutYou = (item) => item.offers.some((o) => /aboutyou\./.test(o.shop));

/**
 * @returns {Promise<{candidates:Array, note?:string}>}
 *   candidate: { shop, name, brand, color, image, url, source:'barcode'|'name', match }
 */
export async function findCandidates(item, { fallbackCountry = 'be', api = {}, aboutYou = true } = {}) {
  if (!aboutYou || hasAboutYou(item)) return { candidates: [] };
  let cc = countryOf(item.offers, fallbackCountry);
  if (!SHOP_IDS[cc]) cc = 'be';
  const watched = { brand: item.brand, name: item.name, color: item.color, gtins: item.offers.map((o) => o.gtin) };

  const gtins = [...new Set(item.offers.filter((o) => o.gtin && o.size === item.size).map((o) => o.gtin))].slice(0, 2);
  for (const gtin of gtins) {
    const found = await findByEan(gtin, cc, api);
    if (found.length) {
      return {
        candidates: found.map((c) => ({ shop: 'About You', ...c, source: 'barcode', match: { level: 'certain', score: 1, same: ['same barcode (GTIN) for this size'], differ: [] } })),
      };
    }
  }

  const found = await searchTerm(searchQuery(item), cc, api);
  const scored = found
    .map((c) => ({ shop: 'About You', ...c, source: 'name', match: compareItems(watched, { brand: c.brand, name: c.name, color: c.color, gtin: null }) }))
    .filter((c) => c.match.score >= 0.5)
    .sort((a, b) => b.match.score - a.match.score)
    .slice(0, 5);
  return { candidates: scored, note: gtins.length ? 'No About You item with the same barcode; showing look-alikes.' : undefined };
}
