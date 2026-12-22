import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { startStack, signIn } from './helpers.js';

let stack;
test.beforeEach(async () => { stack = await startStack(); });
test.afterEach(() => stack.stop());

test('Paste link reads the clipboard, finds the link inside shared text and looks it up', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stack.base });
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.evaluate((t) => navigator.clipboard.writeText(t), `Look at this dress ${stack.shopBase}/dress.html thanks`);
  await page.getByRole('button', { name: 'Paste link' }).click();
  await expect(page.getByLabel('Product link')).toHaveValue(stack.shopBase + '/dress.html');
  await expect(page.locator('#preview')).toContainText('Cocktailjurk - green');
});

test('Paste link explains an empty or link-less clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: stack.base });
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.evaluate(() => navigator.clipboard.writeText('no link here'));
  await page.getByRole('button', { name: 'Paste link' }).click();
  await expect(page.locator('#add-msg')).toContainText('clipboard has no link');
});

test('the alerts card is offered, and the iPhone guide shows this app\'s own address', async ({ page }) => {
  await signIn(page, stack.base);
  await expect(page.locator('#push')).toBeVisible();
  await expect(page.getByRole('button', { name: /Turn (on|off) alerts/ })).toBeVisible();
  await page.getByRole('link', { name: 'How to share from a shop app on iPhone' }).click();
  await expect(page).toHaveURL(/\/shortcut$/);
  await expect(page.getByRole('heading', { name: 'Share a product from a shop app' })).toBeVisible();
  await expect(page.locator('#shortcut-url')).toHaveText(stack.base + '/add?url=');
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
});

test('the service worker shows a notification for every push, readable or not', async ({ page }) => {
  await signIn(page, stack.base);
  const src = await (await page.request.get(stack.base + '/sw.js')).text();
  expect(src).toContain('showNotification');
  expect(src).toMatch(/catch \{[^}]*\}\s*\n\s*event\.waitUntil\(self\.registration\.showNotification/);
  expect(src).toContain('notificationclick');
});
