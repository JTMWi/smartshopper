// Fetches every watched item, records the price, and sends an alert when the
// rule in lib/alert-rules.js says so. An alert is sent once; it re-arms when
// the price goes back above the target.
import { fetchPage } from './fetch-page.js';
import { parseProduct, pickVariant } from './schema-product.js';
import { evaluate, fmt } from './alert-rules.js';
import { parseAboutYouUrl, getProduct } from './aboutyou.js';

export function shopFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

/** Look a page up and return what we would store, without storing anything. */
export async function lookup(url, size, fetchOpts = {}) {
  const ay = fetchOpts.aboutYouApi === false ? null : parseAboutYouUrl(url);
  let product = null;
  let finalUrl = url;
  if (ay) {
    // About You pages carry no product data in their HTML: ask its storefront API.
    try {
      product = await getProduct(ay.id, ay.cc, { fetchImpl: fetchOpts.fetchImpl, apiBase: fetchOpts.aboutYouApiBase, viaBrowser: fetchOpts.aboutYouBrowser });
    } catch (e) {
      // A refusal has nothing to do with the link; only other failures may mean it is not a product page.
      const text = e.refused ? `${e.message}. The link itself may be fine; About You does not let this server read it right now` : `${e.message}. Is it a product page?`;
      throw Object.assign(new Error(text), { status: 502 });
    }
  } else {
    const page = await fetchPage(url, fetchOpts);
    finalUrl = page.finalUrl;
    try {
      product = parseProduct(page.html, finalUrl);
    } catch (e) {
      // A shop that writes its product data in a way we have not seen must give a message, not a crash.
      throw Object.assign(new Error(`I could not read this shop's product data (${e.message})`), { status: 502, cause: e });
    }
  }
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

/** Checks one shop link of an item and sends an alert when it reaches the target. */
export async function checkOffer(db, item, offer, { notifier, fetchOpts, log = console, cache } = {}) {
  let price = null;
  let available = null;
  try {
    // One read per product per run, however many users watch it.
    const key = `${offer.url}|${offer.size ?? ''}`;
    if (cache && !cache.has(key)) cache.set(key, lookup(offer.url, offer.size, fetchOpts));
    const { variant } = await (cache ? cache.get(key) : lookup(offer.url, offer.size, fetchOpts));
    price = variant?.price ?? null;
    available = variant ? variant.available : false;
    db.recordOfferCheck(offer.id, { price, available });
  } catch (e) {
    db.recordOfferCheck(offer.id, { error: e.message });
    log.warn(`[check] ${offer.shop} #${item.id}: ${e.message}`);
    return { offer, shop: offer.shop, price: null, available: null, error: e.message, hit: false, alerted: false };
  }

  const rule = { targetPrice: item.targetPrice, minDiscount: item.minDiscount, referencePrice: item.referencePrice };
  const verdict = evaluate(rule, { price, available });
  let alerted = false;
  if (verdict.hit && !offer.alertedAt) {
    const title = `${item.brand ? item.brand + ' ' : ''}${item.name}${offer.size ? ' (' + offer.size + ')' : ''} is now ${fmt(price, item.currency)} at ${offer.shop}`;
    const body = `${verdict.reason}. At ${offer.shop}.`;
    try {
      await notifier.send({ title, body, url: offer.url }, db.getUser(item.userId ?? 1));
      db.markOfferAlerted(offer.id);
      alerted = true;
    } catch (e) {
      log.error(`[alert] could not send for #${item.id} at ${offer.shop}: ${e.message}`);
    }
  } else if (!verdict.hit && offer.alertedAt) {
    db.clearOfferAlerted(offer.id); // price went back up at this shop: arm its alert again
  }
  return { offer, shop: offer.shop, price, available, hit: verdict.hit, reason: verdict.reason, alerted };
}

/**
 * Checks every shop link of the item, one after the other. A failure at one
 * shop never hides the others. The summary reports the best shop.
 */
export async function checkItem(db, item, opts = {}) {
  const offers = item.offers?.length ? item.offers : db.getItem(item.id).offers;
  const perShop = [];
  for (const offer of offers) perShop.push(await checkOffer(db, item, offer, opts));
  const ok = perShop.filter((r) => !r.error);
  const hits = ok.filter((r) => r.hit);
  const pool = hits.length ? hits : ok.filter((r) => r.available && r.price != null).length ? ok.filter((r) => r.available && r.price != null) : ok.filter((r) => r.price != null);
  const best = [...pool].sort((a, b) => a.price - b.price)[0];
  return {
    item,
    perShop,
    price: best?.price ?? null,
    available: ok.length ? ok.some((r) => r.available) : null,
    hit: hits.length > 0,
    reason: best?.reason ?? (ok.length ? 'no price' : undefined),
    alerted: perShop.some((r) => r.alerted),
    bestShop: best?.shop ?? null,
    error: perShop.length && perShop.every((r) => r.error) ? perShop[0].error : undefined,
  };
}

export async function checkAll(db, opts = {}) {
  const results = [];
  const cache = new Map();
  for (const item of db.listItems(opts.userId)) {
    results.push(await checkItem(db, item, { ...opts, cache }));
  }
  if (opts.userId == null) db.setSetting('last_check_at', String(Date.now()));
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
