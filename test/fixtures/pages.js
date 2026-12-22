// HTML fixtures shaped like the structured data seen on real product pages
// on 22 Dec 2026 (values shortened). One page per shop flavour.
const wrap = (ld, title = 'Shop page') => `<!doctype html><html><head><title>${title}</title>
<script type="application/ld+json">${JSON.stringify(ld)}</script></head><body><h1>${title}</h1></body></html>`;

export function zalandoPage({ price = '179.99', sizes = ['34', '36', '38'], outOfStock = [] } = {}) {
  return wrap({
    '@context': 'https://schema.org', '@type': 'ProductGroup', name: 'Cocktailjurk - green', brand: { '@type': 'Brand', name: 'Swing' },
    color: 'green', image: ['http://127.0.0.1:9/zalando.jpg'], url: 'https://www.zalando.be/swing-cocktailjurk-green-sg721c13d-m11.html',
    productGroupID: 'SG721C13D-M11', variesBy: ['https://schema.org/size'],
    hasVariant: sizes.map((s, i) => ({
      '@type': 'Product', name: 'Cocktailjurk - green', size: s, sku: `SG721C13D-M1100${s}000`, gtin: `40649013418${70 + i}`,
      offers: { '@type': 'Offer', price, priceCurrency: 'EUR', availability: outOfStock.includes(s) ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition' },
    })),
  }, 'Swing Cocktailjurk - Zalando.be');
}

export function aboutYouPage({ price = 39.9 } = {}) {
  return wrap([
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [] },
    {
      '@context': 'https://schema.org', '@type': 'ProductGroup', name: "JACK & JONES Tapered Jeans 'JJIMike JJOriginal'", brand: { '@type': 'Brand', name: 'JACK & JONES' },
      image: ['http://127.0.0.1:9/ay.jpg'], variesBy: ['https://schema.org/size'],
      hasVariant: [
        { '@type': 'Product', name: 'JJIMike (Blauw denim, 27 x 30)', size: '27 x 30', offers: { '@type': 'Offer', availability: 'https://schema.org/OutOfStock', gtin: '5715831006156', price, priceCurrency: 'EUR', sku: 87447668, url: 'https://www.aboutyou.be/p/jack-jones/jeans-29927521?vid=87447668' } },
        { '@type': 'Product', name: 'JJIMike (Blauw denim, 28 x 30)', size: '28 x 30', offers: { '@type': 'Offer', availability: 'https://schema.org/InStock', gtin: '5715831006163', price, priceCurrency: 'EUR', sku: 86801867 } },
      ],
    },
  ], 'JACK & JONES | ABOUT YOU');
}

export function asosPage({ price = 63.99 } = {}) {
  return wrap({
    '@context': 'https://schema.org', '@type': 'Product', name: 'ASOS DESIGN kanten mini-jurk in zwart', sku: '159051039', brand: { '@type': 'Brand', name: 'ASOS DESIGN' },
    image: 'http://127.0.0.1:9/asos.jpg',
    offers: ['159051041', '159051043', '159051045'].map((sku) => ({
      '@type': 'Offer', price, priceCurrency: 'EUR', availability: 'https://schema.org/InStock',
      itemOffered: { '@type': 'IndividualProduct', name: 'ASOS DESIGN kanten mini-jurk in zwart', sku, color: 'zwart' }, seller: { '@type': 'Organization', name: 'ASOS' },
    })),
  }, 'ASOS');
}

export function bijenkorfPage({ price = 265 } = {}) {
  return wrap({
    '@context': 'https://schema.org', '@type': 'Product', name: 'Sandro Mini jurk met ronde hals - Zwart - 42', brand: { '@type': 'Brand', name: 'Sandro' },
    sku: '240301572000000', image: 'http://127.0.0.1:9/bk.jpg',
    offers: { '@type': 'Offer', url: 'https://www.debijenkorf.be/d/sandro-mini-jurk-2403015675-240301572000000', priceCurrency: 'EUR', price, itemCondition: 'https://schema.org/NewCondition', availability: 'https://schema.org/InStock', seller: { '@type': 'Organization', name: 'De Bijenkorf' } },
  }, 'Sandro • deBijenkorf.be');
}

export const noProductPage = '<!doctype html><html><head><title>Home</title></head><body>Welcome</body></html>';

/** The same Swing dress at another shop (About You flavour), same barcodes as zalandoPage unless `gtins` says otherwise. */
export function dressElsewherePage({ price = '169.99', sizes = ['34', '36', '38'], outOfStock = [], gtins = true, name = "Cocktailjurk 'Swing'", brand = 'Swing', color = 'Groen' } = {}) {
  return wrap({
    '@context': 'https://schema.org', '@type': 'ProductGroup', name, brand: { '@type': 'Brand', name: brand }, color,
    image: ['http://127.0.0.1:9/ay-dress.jpg'], variesBy: ['https://schema.org/size'],
    hasVariant: sizes.map((s, i) => ({
      '@type': 'Product', name, size: s,
      offers: {
        '@type': 'Offer', price, priceCurrency: 'EUR', sku: `AY${s}`,
        ...(gtins ? { gtin: `40649013418${70 + i}` } : {}),
        availability: outOfStock.includes(s) ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      },
    })),
  }, 'Swing | ABOUT YOU');
}

/** The Sandro dress at a shop that publishes no barcodes. */
export function sandroElsewherePage({ price = 249 } = {}) {
  return wrap({
    '@context': 'https://schema.org', '@type': 'ProductGroup', name: 'Mini jurk met ronde hals', brand: { '@type': 'Brand', name: 'Sandro' }, color: 'black',
    hasVariant: ['40', '42'].map((s) => ({ '@type': 'Product', name: 'Mini jurk', size: s, offers: { '@type': 'Offer', price, priceCurrency: 'EUR', availability: 'https://schema.org/InStock' } })),
  }, 'Sandro mini dress');
}
