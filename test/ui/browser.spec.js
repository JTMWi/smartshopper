import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { startStack, signIn } from './helpers.js';

// The in-app browser runs a second, real Chrome on the "server" and shows it
// as a picture. The stand-in shop takes the place of the real shops.
let stack;
test.beforeEach(async () => { stack = await startStack({}, { browser: true }); });
test.afterEach(async () => { await stack.stop(); });

const api = (page, path, body) => page.request.post(stack.base + path, { data: body, headers: { 'x-requested-with': 'tracker' } });
const remoteText = async (page) => (await (await page.request.get(stack.base + '/api/browser/state')).json()).state;

async function openStandIn(page) {
  await signIn(page, stack.base);
  await page.getByText('Browse a shop').click();
  await expect(page.locator('#bv-shops button')).toHaveCount(5);
  // The five real shops are listed; the test opens the stand-in shop through the same API the buttons use.
  const r = await api(page, '/api/browser/open', { url: stack.shopBase + '/browse' });
  expect(r.ok()).toBe(true);
  await page.reload();
  await page.getByText('Browse a shop').click();
  await expect(page.locator('#bv-view')).toBeVisible();
  await expect(page.locator('#bv-where')).toContainText('Stand-in shop');
  await expect.poll(async () => page.locator('#bv-shot').evaluate((i) => i.naturalWidth)).toBeGreaterThan(0);
}

test('without the switch the section is absent and the API refuses', async ({ page }) => {
  const plain = await startStack();
  await signIn(page, plain.base);
  await expect(page.locator('#browse')).toBeHidden();
  const r = await page.request.get(plain.base + '/api/browser/shops');
  expect(r.status()).toBe(404);
  await plain.stop();
});

test('the picture is a live JPEG of the shop page', async ({ page }) => {
  await openStandIn(page);
  const shot = await page.request.get(stack.base + '/api/browser/shot');
  expect(shot.headers()['content-type']).toBe('image/jpeg');
  expect((await shot.body()).length).toBeGreaterThan(2000);
});

test('tapping the picture clicks the link under it, and "Use this page" offers the product for tracking', async ({ page }) => {
  await openStandIn(page);
  const box = await page.locator('#bv-shot').boundingBox();
  // The dress link is the top 80 points of a 760-point-high page.
  await page.mouse.click(box.x + box.width / 2, box.y + (40 / 760) * box.height);
  await expect(page.locator('#bv-where')).toContainText('/other-dress');
  await page.getByRole('button', { name: 'Use this page' }).click();
  await expect(page.getByLabel('Product link')).toHaveValue(stack.shopBase + '/other-dress');
  await expect(page.locator('#preview')).toContainText('Cocktailjurk');
});

test('a product found in the browser links straight to an item already tracked', async ({ page }) => {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/dress.html');
  await page.getByLabel(/^Size/).fill('36');
  await page.getByLabel('Alert at price (€)').fill('150');
  await page.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.locator('li.item')).toHaveCount(1);
  await api(page, '/api/browser/open', { url: stack.shopBase + '/other-dress' });
  await page.reload();
  await page.getByText('Browse a shop').click();
  await page.getByRole('button', { name: 'Use this page' }).click();
  await expect(page.locator('#similar')).toContainText('You may already track this item');
  await page.locator('#similar').getByRole('button', { name: /Add as another shop for/ }).click();
  await expect(page.locator('#match')).toContainText('Same item');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  await expect(page.locator('li.item .offers li')).toHaveCount(2);
});

async function watchDress(page) {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/dress.html');
  await page.getByLabel(/^Size/).fill('36');
  await page.getByLabel('Alert at price (€)').fill('150');
  await page.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.locator('li.item')).toHaveCount(1);
}

test('a search button of an item opens that shop here, and Import sends the product to that item', async ({ page }) => {
  await watchDress(page);
  await page.locator('li.item').first().getByRole('button', { name: 'Add another shop' }).click();
  await expect(page.locator('#finder-how')).toContainText('tap Import');
  // The search is a button here, not a link to a new tab.
  await expect(page.locator('#finder-links a')).toHaveCount(0);
  await page.locator('#finder-links').getByRole('button', { name: 'Search About You' }).click();
  await expect(page.locator('#bv-view')).toBeVisible();
  await expect(page.locator('#bv-where')).toContainText('Stand-in shop');
  await expect(page.locator('#bv-target')).toContainText('Looking for another shop for Swing Cocktailjurk - green (36)');
  const importBtn = page.getByRole('button', { name: 'Import into: Swing Cocktailjurk - green (36)' });
  await expect(importBtn).toBeVisible();
  // Open the product from the "search results", then import it.
  await expect.poll(async () => page.locator('#bv-shot').evaluate((i) => i.naturalWidth)).toBeGreaterThan(0);
  const box = await page.locator('#bv-shot').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + (40 / 760) * box.height);
  await expect(page.locator('#bv-where')).toContainText('/other-dress');
  await importBtn.click();
  await expect(page.getByLabel('What is this link?')).toHaveValue(/^\d+$/);
  await expect(page.getByLabel('Product link')).toHaveValue(stack.shopBase + '/other-dress');
  await expect(page.locator('#match')).toContainText('Same item: the barcode matches.');
  // Nothing is added before she confirms.
  await expect(page.locator('li.item .offers')).toBeHidden();
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  await expect(page.locator('li.item').first().locator('.offers li')).toHaveCount(2);
});

test('Import on a page that is not a product says so and adds nothing; the item is remembered after a reload', async ({ page }) => {
  await watchDress(page);
  await page.locator('li.item').first().getByRole('button', { name: 'Add another shop' }).click();
  await page.locator('#finder-links').getByRole('button', { name: 'Search About You' }).click();
  await expect(page.locator('#bv-target')).toBeVisible();
  await page.reload();
  await page.getByText('Browse a shop').click();
  const importBtn = page.getByRole('button', { name: /^Import into: Swing/ });
  await importBtn.click();
  await expect(page.locator('#add-msg')).toContainText('no product data');
  await expect(page.getByRole('button', { name: 'Yes, this is the same item: add this shop' })).toBeDisabled();
  // "Not for this item" turns the button back into the plain one.
  await page.getByText('Browse a shop').scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Not for this item' }).click();
  await expect(page.getByRole('button', { name: 'Use this page' })).toBeVisible();
  await expect(page.locator('#bv-target')).toBeHidden();
});

test('typing goes into the field that was tapped; the scroll buttons move the page', async ({ page }) => {
  await openStandIn(page);
  const box = await page.locator('#bv-shot').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + (120 / 760) * box.height); // the search field
  await page.getByLabel(/Type into the page/).fill('green dress');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByLabel(/Type into the page/)).toHaveValue('');
  const typed = await stack.remotePage().evaluate(() => document.getElementById('out').textContent);
  expect(typed).toBe('Searched: green dress');
  await page.getByRole('button', { name: 'Scroll down' }).click();
  await expect.poll(() => stack.remotePage().evaluate(() => window.scrollY)).toBeGreaterThan(300);
  await page.getByRole('button', { name: 'Scroll up' }).click();
  await expect.poll(() => stack.remotePage().evaluate(() => window.scrollY)).toBeLessThan(100);
});

test('a link that leaves the shops is not opened and the page says so; other addresses are refused', async ({ page }) => {
  await openStandIn(page);
  const box = await page.locator('#bv-shot').boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + (260 / 760) * box.height); // "Leave the shop"
  await expect(page.locator('#bv-msg')).toContainText('leaves the shops');
  expect((await remoteText(page)).url).toContain('/browse');
  const r = await api(page, '/api/browser/open', { url: 'https://example.com/' });
  expect(r.status()).toBe(400);
  const priv = await api(page, '/api/browser/open', { url: 'http://192.168.1.9/' });
  expect(priv.status()).toBe(400);
});

test('Close ends the browser; the section has no accessibility violations', async ({ page }) => {
  await openStandIn(page);
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
  await page.locator('#bv-view').getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#bv-view')).toBeHidden();
  expect((await remoteText(page)).open).toBe(false);
});

test('the server Chrome can fetch a data address and hand back the JSON', async () => {
  const r = await stack.readData(stack.shopBase + '/data.json');
  expect(r.status).toBe(200);
  expect(JSON.parse(r.body).seenUserAgent).toMatch(/Chrome\//);
  expect(JSON.parse(r.body).seenUserAgent).not.toMatch(/Headless/);
  const refused = await stack.readData(stack.shopBase + '/blocked');
  expect(refused.status).toBe(403);
});

test('the picture follows the page several times a second after an action, and a wheel burst is one step', async ({ page }) => {
  await openStandIn(page);
  let shots = 0;
  let inputs = 0;
  page.on('request', (r) => { if (r.url().includes('/api/browser/shot')) shots++; if (r.url().includes('/api/browser/input')) inputs++; });
  const box = await page.locator('#bv-shot').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await stack.remotePage().evaluate(() => window.scrollY))).toBeGreaterThan(300);
  expect(inputs).toBeLessThanOrEqual(3);
  shots = 0;
  await page.waitForTimeout(2000);
  expect(shots).toBeGreaterThanOrEqual(5);
});
