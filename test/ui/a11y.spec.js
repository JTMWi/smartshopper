import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { startStack, signIn } from './helpers.js';

let stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(() => stack.stop());

test('login screen has no accessibility violations', async ({ page }) => {
  await page.goto(stack.base + '/');
  await page.getByLabel('Password').waitFor();
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
});

test('tracker with items and the open add form has no accessibility violations', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/dress.html');
  await page.getByLabel('Alert at price (€)').fill('100');
  await page.getByRole('button', { name: 'Start watching' }).click();
  await page.locator('li.item').first().waitFor();
  await page.getByText('Watch a new item').click();
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
});

test('security headers and a strict CSP are sent', async ({ page }) => {
  const res = await page.goto(stack.base + '/');
  const h = res.headers();
  expect(h['content-security-policy']).toContain("default-src 'self'");
  expect(h['content-security-policy']).not.toContain('unsafe');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['x-frame-options']).toBe('DENY');
  // the page must work under that CSP: no console errors
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.getByLabel('Password').waitFor();
  expect(errors).toEqual([]);
});
