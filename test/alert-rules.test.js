import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evaluate, discountPercent, parseRule } from '../lib/alert-rules.js';

test('discount percent, hand computed', () => {
  assert.equal(discountPercent(100, 70), 30);
  assert.equal(discountPercent(179.99, 125.99), 30);
  assert.equal(discountPercent(0, 10), 0);
  assert.equal(discountPercent(50, 60), 0);
});

test('target price rule', () => {
  const rule = { targetPrice: 50, minDiscount: null, referencePrice: 80 };
  assert.equal(evaluate(rule, { price: 50, available: true }).hit, true);
  assert.equal(evaluate(rule, { price: 50.01, available: true }).hit, false);
  assert.equal(evaluate(rule, { price: 40, available: false }).hit, false, 'sold out never alerts');
  assert.equal(evaluate(rule, { price: null, available: true }).hit, false);
});

test('minimum discount rule against the reference price', () => {
  const rule = { targetPrice: null, minDiscount: 30, referencePrice: 100 };
  assert.equal(evaluate(rule, { price: 70, available: true }).hit, true);
  assert.equal(evaluate(rule, { price: 71, available: true }).hit, false);
  assert.match(evaluate(rule, { price: 60, available: true }).reason, /40%/);
});

test('either rule can trigger', () => {
  const rule = { targetPrice: 50, minDiscount: 30, referencePrice: 100 };
  assert.equal(evaluate(rule, { price: 69, available: true }).hit, true);
  assert.equal(evaluate(rule, { price: 50, available: true }).hit, true);
  assert.equal(evaluate(rule, { price: 75, available: true }).hit, false);
});

test('parseRule validates input', () => {
  assert.deepEqual(parseRule({ targetPrice: '49,99', minDiscount: '' }), { targetPrice: 49.99, minDiscount: null });
  assert.deepEqual(parseRule({ targetPrice: '', minDiscount: '30' }), { targetPrice: null, minDiscount: 30 });
  assert.throws(() => parseRule({ targetPrice: '', minDiscount: '' }), /target price or a minimum discount/);
  assert.throws(() => parseRule({ targetPrice: 'abc' }), /number/);
  assert.throws(() => parseRule({ minDiscount: '150' }), /between 0 and 100/);
});

test('the alert maths lives in exactly one file', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'data', 'test'].includes(e.name)) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.js$/.test(e.name) && !f.endsWith('lib/alert-rules.js')) {
        const src = fs.readFileSync(f, 'utf8');
        if (/function\s+(evaluate|discountPercent)\s*\(|(evaluate|discountPercent)\s*=\s*\(/.test(src)) offenders.push(path.relative(root, f));
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, []);
});
