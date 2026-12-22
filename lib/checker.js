// Fetches every watched item, records the price, and sends an alert when the
// rule in lib/alert-rules.js says so. An alert is sent once; it re-arms when
// the price goes back above the target.
import { fetchPage } from './fetch-page.js';
import { parseProduct, pickVariant } from './schema-product.js';
import { evaluate, fmt } from './alert-rules.js';

export function shopFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

/** Look a page up and return what we would store, without storing anything. */
export async function lookup(url, size, fetchOpts) {
  const { html, finalUrl } = await fetchPage(url, fetchOpts);
  const product = parseProduct(html, finalUrl);
  if (!product) {
    throw Object.assign(new Error('This page has no product data I can read. Is it a product page?'), { status: 422 });
  }
  const variant = pickVariant(product.variants, size);
  if (size && !variant) {
    const sizes = product.variants.map((v) => v.size).filter(Boolean);
    throw Object.assign(new Error(`Size "${size}" not found. Sizes on the page: ${sizes.join(', ') || 'none listed'}`), { status: 422, sizes });
  }
  return { product, variant, finalUrl };
}

export async function checkItem(db, item, { notifier, fetchOpts, log = console } = {}) {
  let price = null;
  let available = null;
  try {
    const { variant } = await lookup(item.url, item.size, fetchOpts);
    price = variant?.price ?? null;
    available = variant ? variant.available : false;
    db.recordCheck(item.id, { price, available });
  } catch (e) {
    db.recordCheck(item.id, { error: e.message });
    log.warn(`[check] ${item.shop} #${item.id}: ${e.message}`);
    return { item, price: null, available: null, error: e.message, hit: false };
  }

  const rule = { targetPrice: item.targetPrice, minDiscount: item.minDiscount, referencePrice: item.referencePrice };
  const verdict = evaluate(rule, { price, available });
  let alerted = false;
  if (verdict.hit && !item.alertedAt) {
    const title = `${item.brand ? item.brand + ' ' : ''}${item.name}${item.size ? ' (' + item.size + ')' : ''} is now ${fmt(price, item.currency)}`;
    const body = `${verdict.reason}. At ${item.shop}.`;
    try {
      await notifier.send({ title, body, url: item.url });
      db.markAlerted(item.id);
      alerted = true;
    } catch (e) {
      log.error(`[alert] could not send for #${item.id}: ${e.message}`);
    }
  } else if (!verdict.hit && item.alertedAt) {
    db.clearAlerted(item.id); // price went back up: arm the alert again
  }
  return { item, price, available, hit: verdict.hit, reason: verdict.reason, alerted };
}

export async function checkAll(db, opts) {
  const results = [];
  for (const item of db.listItems()) {
    results.push(await checkItem(db, item, opts));
  }
  db.setSetting('last_check_at', String(Date.now()));
  return results;
}

/** Runs checkAll once a day at `hour` (server time), and on start if the last run is older than 20h. */
export function schedule(db, opts, { hour = 7, setTimeoutImpl = setTimeout, now = () => new Date(), log = console } = {}) {
  let timer = null;
  const run = async () => {
    try {
      const r = await checkAll(db, opts);
      log.info(`[check] ${r.length} items checked, ${r.filter((x) => x.alerted).length} alerts sent`);
    } catch (e) {
      log.error(`[check] run failed: ${e.message}`);
    }
    arm();
  };
  const arm = () => {
    const n = now();
    const next = new Date(n);
    next.setHours(hour, 0, 0, 0);
    if (next <= n) next.setDate(next.getDate() + 1);
    timer = setTimeoutImpl(run, next - n);
  };
  const last = Number(db.getSetting('last_check_at') || 0);
  if (Date.now() - last > 20 * 3600 * 1000 && db.listItems().length) {
    setTimeoutImpl(run, 5000);
  } else {
    arm();
  }
  return { stop: () => clearTimeout(timer) };
}
