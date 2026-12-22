// The one place that decides whether a watched item should alert.
// Loaded by both the server (checker) and the browser (public/app.js), so
// keep it dependency-free and plain ES module.

/**
 * @typedef {Object} Rule
 * @property {number|null} targetPrice   alert when price <= targetPrice
 * @property {number|null} minDiscount   alert when discount % vs referencePrice >= minDiscount
 * @property {number}      referencePrice price when the item was added (or the highest seen)
 */

export function discountPercent(referencePrice, price) {
  if (!(referencePrice > 0) || !(price >= 0)) return 0;
  return Math.max(0, Math.round(((referencePrice - price) / referencePrice) * 1000) / 10);
}

/**
 * @param {Rule} rule
 * @param {{price:number|null, available:boolean}} offer latest offer for the watched size
 * @returns {{hit:boolean, reason:string}}
 */
export function evaluate(rule, offer) {
  if (!offer || offer.price == null) return { hit: false, reason: 'no price' };
  if (!offer.available) return { hit: false, reason: 'not in stock' };
  const reasons = [];
  if (rule.targetPrice != null && offer.price <= rule.targetPrice) {
    reasons.push(`price ${fmt(offer.price)} is at or below ${fmt(rule.targetPrice)}`);
  }
  if (rule.minDiscount != null && rule.referencePrice > 0) {
    const d = discountPercent(rule.referencePrice, offer.price);
    if (d >= rule.minDiscount) reasons.push(`discount ${d}% is at or above ${rule.minDiscount}%`);
  }
  if (reasons.length === 0) return { hit: false, reason: 'target not reached' };
  return { hit: true, reason: reasons.join('; ') };
}

export function fmt(n, currency = 'EUR') {
  if (n == null || Number.isNaN(n)) return '–';
  return `${currency === 'EUR' ? '€' : currency + ' '}${Number(n).toFixed(2)}`;
}

/** Normalise user input: empty strings become null, numbers are parsed. */
export function parseRule(input) {
  const num = (v) => {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) && n >= 0 ? n : NaN;
  };
  const targetPrice = num(input.targetPrice);
  const minDiscount = num(input.minDiscount);
  if (Number.isNaN(targetPrice)) throw new Error('Target price must be a number');
  if (Number.isNaN(minDiscount) || (minDiscount != null && minDiscount > 100)) {
    throw new Error('Minimum discount must be a percentage between 0 and 100');
  }
  if (targetPrice == null && minDiscount == null) {
    throw new Error('Give a target price or a minimum discount');
  }
  return { targetPrice, minDiscount };
}
