import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, SCHEMA_VERSION } from '../lib/db.js';

test('a database written by version 1 opens in the current version with its items intact', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-'));
  const db1 = openDb(dir);
  const id = db1.insertItem({ url: 'https://shop.example/a', shop: 'shop.example', name: 'A', targetPrice: 10, referencePrice: 20, currency: 'EUR' });
  db1.recordCheck(id, { price: 12, available: true });
  db1.close();

  const db2 = openDb(dir);
  const it = db2.getItem(id);
  assert.equal(it.name, 'A');
  assert.equal(it.lastPrice, 12);
  assert.equal(Number(db2.getSetting('schema_version')), SCHEMA_VERSION);
  assert.equal(db2.changes(id).length, 1);
  db2.close();
});

test('every item change is recorded in history', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-'));
  const db = openDb(dir);
  const id = db.insertItem({ url: 'u', shop: 's', name: 'n', targetPrice: 5 });
  db.updateItem(id, { targetPrice: 4 }, 1);
  assert.throws(() => db.updateItem(id, { targetPrice: 3 }, 1), /changed elsewhere/);
  db.deleteItem(id);
  assert.deepEqual(db.changes(id).map((c) => c.action), ['delete', 'update', 'create']);
  db.close();
});
