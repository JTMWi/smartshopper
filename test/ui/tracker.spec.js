import { test, expect } from '@playwright/test';
import { startStack, signIn } from './helpers.js';

let stack;
test.beforeAll(async () => { stack = await startStack(); });
test.afterAll(() => stack.stop());

test('wrong password shows a message, right one opens the tracker', async ({ page }) => {
  await page.goto(stack.base + '/');
  await expect(page.getByRole('heading', { name: 'SmartShopper' })).toBeVisible();
  await page.getByLabel('Password').fill('nope');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#login-msg')).toHaveText('Wrong password');
  await page.getByLabel('Password').fill('ui-test-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Nothing watched yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('watch an item: look up, pick a size, set a target, see it listed', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/dress.html');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.locator('#preview')).toContainText('Swing Cocktailjurk - green');
  await expect(page.locator('#preview')).toContainText('Now €179.99');
  await page.getByLabel(/^Size/).fill('36');
  await page.getByLabel('Alert at price (€)').fill('120');
  await page.getByRole('button', { name: 'Start watching' }).click();
  const item = page.locator('li.item').first();
  await expect(item).toContainText('Cocktailjurk - green');
  await expect(item).toContainText('size 36');
  await expect(item.locator('.now')).toHaveText('€179.99');
  await expect(item.locator('.target')).toContainText('≤ €120.00');
  await expect(item.locator('.status')).toHaveText('watching');
  await expect(page.locator('#count')).toHaveText('1 item watched');
});

test('a bad size is explained with the sizes on the page', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/dress.html');
  await page.getByLabel(/^Size/).fill('50');
  await page.getByLabel('Alert at price (€)').fill('10');
  await page.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.locator('#add-msg')).toContainText('Sizes on the page: 34, 36, 38');
});

test('a link without product data and an empty target are refused in place', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/home');
  await page.getByLabel(/^Size/).focus(); // leaving the link field runs the look-up
  await expect(page.locator('#add-msg')).toContainText('no product data');
  await page.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.locator('#add-msg')).toContainText('Give a target price or a minimum discount');
  await page.getByLabel('or at discount (%)').fill('20');
  await page.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.locator('#add-msg')).toContainText('no product data');
});

test('check now, price drop, alert sent, edit target, remove', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/sandro');
  await page.getByLabel('Alert at price (€)').fill('200');
  await page.getByRole('button', { name: 'Start watching' }).click();
  const item = page.locator('li.item', { hasText: 'Sandro' });
  await expect(item.locator('.size')).toHaveText('size 42');

  const before = stack.pushes.length;
  await item.getByRole('button', { name: 'Check now' }).click();
  await expect(page.locator('#list-msg')).toContainText('Now €265.00');
  expect(stack.pushes.length).toBe(before);

  await item.getByRole('button', { name: 'Edit target' }).click();
  const form = item.locator('form.edit');
  await form.locator('input[name=targetPrice]').fill('300');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(item.locator('.target')).toContainText('≤ €300.00');
  await expect(item.locator('.status')).toHaveText('at target');

  await item.getByRole('button', { name: 'Check now' }).click();
  await expect(page.locator('#list-msg')).toHaveText('Target reached, alert sent.');
  await expect.poll(() => stack.pushes.length).toBe(before + 1);
  expect(stack.pushes.at(-1).title).toContain('Sandro');
  await expect(item.locator('.status')).toHaveText('alerted');

  await item.getByRole('button', { name: 'Remove' }).click();
  await item.getByRole('button', { name: 'Really remove?' }).click();
  await expect(page.locator('li.item', { hasText: 'Sandro' })).toHaveCount(0);
});

test('a shared link opens the form pre-filled (share target / shortcut)', async ({ page }) => {
  await signIn(page, stack.base);
  await page.goto(`${stack.base}/add?text=${encodeURIComponent('Look at this ' + stack.shopBase + '/jeans')}`);
  await expect(page.getByLabel('Product link')).toHaveValue(stack.shopBase + '/jeans');
  await expect(page.locator('#preview')).toContainText('JACK & JONES');
  await expect(page.locator('#preview')).toContainText('1 of 2 sizes in stock');
  const options = page.locator('#sizes option');
  await expect(options).toHaveCount(2);
});

test('sign out hides the tracker and the API refuses', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Password')).toBeVisible();
  const r = await page.request.get(stack.base + '/api/items');
  expect(r.status()).toBe(401);
});
