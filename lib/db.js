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

export const SCHEMA_VERSION = 1;

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'tracker.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get('schema_version');
  if (!v) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
  return wrap(db);
}

export function openMemoryDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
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
    createSession: (id, ttlMs) => db.prepare('INSERT INTO sessions (id, created_at, expires_at) VALUES (?, ?, ?)').run(id, now(), now() + ttlMs),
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
    listItems: () => db.prepare('SELECT * FROM items ORDER BY created_at DESC').all().map(rowToItem),
    getItem: (id) => {
      const r = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
      return r ? rowToItem(r) : null;
    },
    insertItem: (it) => {
      const t = now();
      const r = db.prepare(`INSERT INTO items (url, shop, name, brand, image, color, size, target_price, min_discount, reference_price, currency,
        last_price, last_available, last_checked_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        it.url, it.shop, it.name, it.brand ?? null, it.image ?? null, it.color ?? null, it.size ?? null,
        it.targetPrice ?? null, it.minDiscount ?? null, it.referencePrice ?? null, it.currency || 'EUR',
        it.lastPrice ?? null, it.lastAvailable == null ? null : it.lastAvailable ? 1 : 0, it.lastCheckedAt ?? null, t, t,
      );
      const id = Number(r.lastInsertRowid);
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
    /** Written by the checker only. */
    recordCheck: (id, { price, available, error }) => {
      const t = now();
      db.prepare('INSERT INTO price_history (item_id, checked_at, price, available, error) VALUES (?,?,?,?,?)').run(id, t, price ?? null, available == null ? null : available ? 1 : 0, error ?? null);
      if (error) {
        db.prepare('UPDATE items SET last_checked_at = ?, last_error = ? WHERE id = ?').run(t, error, id);
      } else {
        db.prepare('UPDATE items SET last_checked_at = ?, last_error = NULL, last_price = ?, last_available = ? WHERE id = ?').run(t, price ?? null, available ? 1 : 0, id);
      }
    },
    markAlerted: (id) => db.prepare('UPDATE items SET alerted_at = ? WHERE id = ?').run(now(), id),
    clearAlerted: (id) => db.prepare('UPDATE items SET alerted_at = NULL WHERE id = ?').run(id),
    history: (id, limit = 60) => db.prepare('SELECT checked_at, price, available, error FROM price_history WHERE item_id = ? ORDER BY checked_at DESC LIMIT ?').all(id, limit),
    recordChange: (itemId, action, oldObj, newObj) => db.prepare('INSERT INTO item_history (item_id, at, action, old_json, new_json) VALUES (?,?,?,?,?)').run(itemId, now(), action, oldObj ? JSON.stringify(oldObj) : null, newObj ? JSON.stringify(newObj) : null),
    changes: (itemId) => db.prepare('SELECT * FROM item_history WHERE item_id = ? ORDER BY id DESC').all(itemId),
  };
  return api;
}

function rowToItem(r) {
  return {
    id: r.id,
    url: r.url,
    shop: r.shop,
    name: r.name,
    brand: r.brand,
    image: r.image,
    color: r.color,
    size: r.size,
    targetPrice: r.target_price,
    minDiscount: r.min_discount,
    referencePrice: r.reference_price,
    currency: r.currency,
    lastPrice: r.last_price,
    lastAvailable: r.last_available == null ? null : r.last_available === 1,
    lastCheckedAt: r.last_checked_at,
    lastError: r.last_error,
    alertedAt: r.alerted_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    version: r.version,
  };
}
