// SQLite via node:sqlite. Every write that changes a watched item goes
// through `recordChange` so there is a history to look back on.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
  ip TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL,
  shop TEXT NOT NULL,
  name TEXT NOT NULL,
  brand TEXT,
  image TEXT,
  color TEXT,
  size TEXT,
  target_price REAL,
  min_discount REAL,
  reference_price REAL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  last_price REAL,
  last_available INTEGER,
  last_checked_at INTEGER,
  last_error TEXT,
  alerted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL,
  price REAL,
  available INTEGER,
  error TEXT
);
CREATE INDEX IF NOT EXISTS idx_history_item ON price_history(item_id, checked_at);
CREATE TABLE IF NOT EXISTS item_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL,
  at INTEGER NOT NULL,
  action TEXT NOT NULL,
  old_json TEXT,
  new_json TEXT
);
`;

// 2: one watched item can have several shop links ("offers").
// 3: users (one, for now) own items and sessions; push subscriptions.
export const SCHEMA_VERSION = 3;

const OFFERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  shop TEXT NOT NULL,
  size TEXT,
  gtin TEXT,
  sku TEXT,
  last_price REAL,
  last_available INTEGER,
  last_checked_at INTEGER,
  last_error TEXT,
  alerted_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offers_item ON offers(item_id);
`;

const USERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  ntfy_topic TEXT,
  email TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`;

function addColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

/** Brings a version 1 database up to date: adds offers, one per existing item, and links history to them. */
function migrate(db) {
  db.exec(OFFERS_SCHEMA);
  const cols = db.prepare('PRAGMA table_info(price_history)').all().map((c) => c.name);
  if (!cols.includes('offer_id')) db.exec('ALTER TABLE price_history ADD COLUMN offer_id INTEGER');
  db.exec(`INSERT INTO offers (item_id, url, shop, size, last_price, last_available, last_checked_at, last_error, alerted_at, created_at)
    SELECT i.id, i.url, i.shop, i.size, i.last_price, i.last_available, i.last_checked_at, i.last_error, i.alerted_at, i.created_at
    FROM items i WHERE NOT EXISTS (SELECT 1 FROM offers o WHERE o.item_id = i.id)`);
  db.exec(`UPDATE price_history SET offer_id = (SELECT MIN(o.id) FROM offers o WHERE o.item_id = price_history.item_id) WHERE offer_id IS NULL`);
  // Version 3: everything so far belongs to the one existing user (id 1).
  db.exec(USERS_SCHEMA);
  db.prepare("INSERT INTO users (id, name, created_at) SELECT 1, 'Dorina', ? WHERE NOT EXISTS (SELECT 1 FROM users WHERE id = 1)").run(Date.now());
  addColumn(db, 'items', 'user_id', 'INTEGER NOT NULL DEFAULT 1');
  addColumn(db, 'sessions', 'user_id', 'INTEGER NOT NULL DEFAULT 1');
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('schema_version', String(SCHEMA_VERSION));
}

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'tracker.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return wrap(db);
}

export function openMemoryDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  migrate(db);
  return wrap(db);
}

function wrap(db) {
  const now = () => Date.now();
  const api = {
    raw: db,
    close: () => db.close(),

    // settings
    getSetting: (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null,
    setSetting: (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v)),

    // sessions
    createSession: (id, ttlMs, userId = 1) => db.prepare('INSERT INTO sessions (id, created_at, expires_at, user_id) VALUES (?, ?, ?, ?)').run(id, now(), now() + ttlMs, userId),

    // users and push subscriptions
    getUser: (id) => {
      const r = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
      return r ? { id: r.id, name: r.name, ntfyTopic: r.ntfy_topic, email: r.email } : null;
    },
    updateUser: (id, { ntfyTopic, email }) => {
      if (ntfyTopic !== undefined) db.prepare('UPDATE users SET ntfy_topic = ? WHERE id = ?').run(ntfyTopic || null, id);
      if (email !== undefined) db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email || null, id);
    },
    addPush: (userId, { endpoint, keys }) => db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?,?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`).run(userId, endpoint, keys.p256dh, keys.auth, now()),
    listPush: (userId) => db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?').all(userId).map((r) => ({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } })),
    removePush: (endpoint) => db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint),
    getSession: (id) => {
      const s = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
      if (!s) return null;
      if (s.expires_at < now()) {
        db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
        return null;
      }
      return s;
    },
    deleteSession: (id) => db.prepare('DELETE FROM sessions WHERE id = ?').run(id),
    purgeSessions: () => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now()),

    // login throttling
    getAttempts: (ip) => db.prepare('SELECT * FROM login_attempts WHERE ip = ?').get(ip) || { ip, failures: 0, locked_until: 0 },
    recordFailure: (ip, lockMs, maxFailures) => {
      const a = api.getAttempts(ip);
      const failures = a.failures + 1;
      const locked_until = failures >= maxFailures ? now() + lockMs : 0;
      db.prepare('INSERT INTO login_attempts (ip, failures, locked_until) VALUES (?, ?, ?) ON CONFLICT(ip) DO UPDATE SET failures = excluded.failures, locked_until = excluded.locked_until').run(ip, failures >= maxFailures ? 0 : failures, locked_until);
    },
    clearFailures: (ip) => db.prepare('DELETE FROM login_attempts WHERE ip = ?').run(ip),

    // items
    /** Every item of one user; with no user, every item (the daily check). */
    listItems: (userId) => {
      const byItem = new Map();
      for (const o of db.prepare('SELECT * FROM offers ORDER BY id').all()) {
        if (!byItem.has(o.item_id)) byItem.set(o.item_id, []);
        byItem.get(o.item_id).push(rowToOffer(o));
      }
      const rows = userId == null ? db.prepare('SELECT * FROM items ORDER BY created_at DESC, id DESC').all() : db.prepare('SELECT * FROM items WHERE user_id = ? ORDER BY created_at DESC, id DESC').all(userId);
      return rows.map((r) => rowToItem(r, byItem.get(r.id) || []));
    },
    getItem: (id) => {
      const r = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
      return r ? rowToItem(r, db.prepare('SELECT * FROM offers WHERE item_id = ? ORDER BY id').all(id).map(rowToOffer)) : null;
    },
    getOffer: (id) => {
      const r = db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
      return r ? rowToOffer(r) : null;
    },
    /** Another shop link for an existing item. */
    addOffer: (itemId, o) => {
      const r = db.prepare(`INSERT INTO offers (item_id, url, shop, size, gtin, sku, last_price, last_available, last_checked_at, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(itemId, o.url, o.shop, o.size ?? null, o.gtin ?? null, o.sku ?? null,
        o.lastPrice ?? null, o.lastAvailable == null ? null : o.lastAvailable ? 1 : 0, o.lastCheckedAt ?? null, now());
      const before = api.getItem(itemId);
      db.prepare('UPDATE items SET updated_at = ?, version = version + 1 WHERE id = ?').run(now(), itemId);
      api.recordChange(itemId, 'add-shop', before, api.getItem(itemId));
      return Number(r.lastInsertRowid);
    },
    removeOffer: (itemId, offerId) => {
      const before = api.getItem(itemId);
      const n = db.prepare('DELETE FROM offers WHERE id = ? AND item_id = ?').run(offerId, itemId).changes;
      if (!n) return false;
      db.prepare('UPDATE items SET updated_at = ?, version = version + 1 WHERE id = ?').run(now(), itemId);
      api.recordChange(itemId, 'remove-shop', before, api.getItem(itemId));
      return true;
    },
    insertItem: (it) => {
      const t = now();
      const r = db.prepare(`INSERT INTO items (user_id, url, shop, name, brand, image, color, size, target_price, min_discount, reference_price, currency,
        last_price, last_available, last_checked_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        it.userId ?? 1, it.url, it.shop, it.name, it.brand ?? null, it.image ?? null, it.color ?? null, it.size ?? null,
        it.targetPrice ?? null, it.minDiscount ?? null, it.referencePrice ?? null, it.currency || 'EUR',
        it.lastPrice ?? null, it.lastAvailable == null ? null : it.lastAvailable ? 1 : 0, it.lastCheckedAt ?? null, t, t,
      );
      const id = Number(r.lastInsertRowid);
      db.prepare(`INSERT INTO offers (item_id, url, shop, size, gtin, sku, last_price, last_available, last_checked_at, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, it.url, it.shop, it.size ?? null, it.gtin ?? null, it.sku ?? null,
        it.lastPrice ?? null, it.lastAvailable == null ? null : it.lastAvailable ? 1 : 0, it.lastCheckedAt ?? null, t);
      api.recordChange(id, 'create', null, api.getItem(id));
      return id;
    },
    /** Update with optimistic locking: expectedVersion must match or a 409-style error is thrown. */
    updateItem: (id, patch, expectedVersion) => {
      const before = api.getItem(id);
      if (!before) throw Object.assign(new Error('Item not found'), { status: 404 });
      if (expectedVersion != null && before.version !== expectedVersion) {
        throw Object.assign(new Error('Item was changed elsewhere'), { status: 409, current: before });
      }
      const cols = {
        target_price: patch.targetPrice, min_discount: patch.minDiscount, size: patch.size, reference_price: patch.referencePrice,
        name: patch.name, brand: patch.brand, image: patch.image, color: patch.color,
      };
      const sets = [];
      const vals = [];
      for (const [k, v] of Object.entries(cols)) {
        if (v !== undefined) {
          sets.push(`${k} = ?`);
          vals.push(v);
        }
      }
      if (!sets.length) return before;
      sets.push('updated_at = ?', 'version = version + 1', 'alerted_at = NULL');
      vals.push(now(), id);
      db.prepare(`UPDATE items SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
      db.prepare('UPDATE offers SET alerted_at = NULL WHERE item_id = ?').run(id);
      // A new size applies to the shops that were still on the old one.
      if (patch.size !== undefined && before.size !== patch.size) {
        db.prepare('UPDATE offers SET size = ? WHERE item_id = ? AND size IS ?').run(patch.size, id, before.size);
      }
      const after = api.getItem(id);
      api.recordChange(id, 'update', before, after);
      return after;
    },
    deleteItem: (id) => {
      const before = api.getItem(id);
      if (!before) return false;
      db.prepare('DELETE FROM items WHERE id = ?').run(id);
      api.recordChange(id, 'delete', before, null);
      return true;
    },
    /** Written by the checker only. Records the result for one shop link. */
    recordOfferCheck: (offerId, { price, available, error }) => {
      const t = now();
      const o = db.prepare('SELECT item_id FROM offers WHERE id = ?').get(offerId);
      if (!o) return;
      db.prepare('INSERT INTO price_history (item_id, offer_id, checked_at, price, available, error) VALUES (?,?,?,?,?,?)').run(o.item_id, offerId, t, price ?? null, available == null ? null : available ? 1 : 0, error ?? null);
      if (error) {
        db.prepare('UPDATE offers SET last_checked_at = ?, last_error = ? WHERE id = ?').run(t, error, offerId);
      } else {
        db.prepare('UPDATE offers SET last_checked_at = ?, last_error = NULL, last_price = ?, last_available = ? WHERE id = ?').run(t, price ?? null, available ? 1 : 0, offerId);
      }
    },
    /** Same, for the item's first shop link. */
    recordCheck: (itemId, result) => {
      const o = db.prepare('SELECT id FROM offers WHERE item_id = ? ORDER BY id LIMIT 1').get(itemId);
      if (o) api.recordOfferCheck(o.id, result);
    },
    markOfferAlerted: (offerId) => db.prepare('UPDATE offers SET alerted_at = ? WHERE id = ?').run(now(), offerId),
    clearOfferAlerted: (offerId) => db.prepare('UPDATE offers SET alerted_at = NULL WHERE id = ?').run(offerId),
    markAlerted: (id) => db.prepare('UPDATE offers SET alerted_at = ? WHERE item_id = ?').run(now(), id),
    clearAlerted: (id) => db.prepare('UPDATE offers SET alerted_at = NULL WHERE item_id = ?').run(id),
    history: (id, limit = 60) => db.prepare(`SELECT h.checked_at, h.price, h.available, h.error, h.offer_id, o.shop FROM price_history h
      LEFT JOIN offers o ON o.id = h.offer_id WHERE h.item_id = ? ORDER BY h.checked_at DESC, h.id DESC LIMIT ?`).all(id, limit),
    recordChange: (itemId, action, oldObj, newObj) => db.prepare('INSERT INTO item_history (item_id, at, action, old_json, new_json) VALUES (?,?,?,?,?)').run(itemId, now(), action, oldObj ? JSON.stringify(oldObj) : null, newObj ? JSON.stringify(newObj) : null),
    changes: (itemId) => db.prepare('SELECT * FROM item_history WHERE item_id = ? ORDER BY id DESC').all(itemId),
  };
  return api;
}

function rowToOffer(r) {
  return {
    id: r.id,
    itemId: r.item_id,
    url: r.url,
    shop: r.shop,
    size: r.size,
    gtin: r.gtin,
    sku: r.sku,
    lastPrice: r.last_price,
    lastAvailable: r.last_available == null ? null : r.last_available === 1,
    lastCheckedAt: r.last_checked_at,
    lastError: r.last_error,
    alertedAt: r.alerted_at,
    createdAt: r.created_at,
  };
}

/** Order shop links: cheapest in-stock first, then sold out, then those with no price yet. */
export function rankOffers(offers) {
  const tier = (o) => (o.lastPrice == null ? 2 : o.lastAvailable === false ? 1 : 0);
  return [...offers].sort((a, b) => tier(a) - tier(b) || (a.lastPrice ?? 0) - (b.lastPrice ?? 0) || a.id - b.id);
}

function rowToItem(r, offers = []) {
  const ranked = rankOffers(offers);
  const best = ranked[0];
  const priced = offers.filter((o) => o.lastPrice != null);
  const failed = offers.length > 0 && offers.every((o) => o.lastError);
  const alerted = offers.map((o) => o.alertedAt).filter(Boolean);
  const checked = offers.map((o) => o.lastCheckedAt).filter(Boolean);
  return {
    id: r.id,
    userId: r.user_id,
    url: best ? best.url : r.url,
    shop: best ? best.shop : r.shop,
    name: r.name,
    brand: r.brand,
    image: r.image,
    color: r.color,
    size: r.size,
    targetPrice: r.target_price,
    minDiscount: r.min_discount,
    referencePrice: r.reference_price,
    currency: r.currency,
    offers: ranked,
    bestOfferId: best && best.lastPrice != null ? best.id : null,
    lastPrice: best ? best.lastPrice : null,
    lastAvailable: !offers.length || !priced.length ? null : offers.some((o) => o.lastAvailable === true),
    lastCheckedAt: checked.length ? Math.max(...checked) : null,
    lastError: failed ? offers[0].lastError : null,
    alertedAt: alerted.length ? Math.max(...alerted) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}
