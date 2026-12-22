// Run once from the machine that runs SmartShopper to check About You's API:
//   node scripts/probe-aboutyou.js https://www.aboutyou.be/p/brand/name-12345678
// Prints the sizes, barcodes, prices and stock exactly as the checker reads them.
// Compare them with the product page: the price must be the one on the page.
import { parseAboutYouUrl, getProduct } from '../lib/aboutyou.js';

const url = process.argv[2];
const ay = url && parseAboutYouUrl(url);
if (!ay) {
  console.error('Usage: node scripts/probe-aboutyou.js <About You product link>');
  process.exit(2);
}
try {
  const p = await getProduct(ay.id, ay.cc);
  console.log(`${p.brand} ${p.name} (${p.color})`);
  console.table(p.variants.map((v) => ({ size: v.size, ean: v.gtin, price: v.price, currency: v.currency, inStock: v.available })));
} catch (e) {
  console.error(`Failed: ${e.message}`);
  process.exit(1);
}
