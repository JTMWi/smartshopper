import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { startStack, signIn } from './helpers.js';

let stack;
test.beforeEach(async () => { stack = await startStack(); });
test.afterEach(() => stack.stop());

async function watchDress(page, { target = '150' } = {}) {
  await signIn(page, stack.base);
  await page.getByText('Watch a new item').click();
  await page.getByLabel('Product link').fill(stack.shopBase + '/dress.html');
  await page.getByLabel(/^Size/).fill('36');
  await page.getByLabel('Alert at price (€)').fill(target);
  await page.getByRole('button', { name: 'Start watching' }).click();
  await expect(page.locator('li.item')).toHaveCount(1);
}

async function addOtherShop(page, url) {
  await page.locator('li.item').first().getByRole('button', { name: 'Add another shop' }).click();
  await expect(page.getByLabel('What is this link?')).toHaveValue(/\d+/);
  await page.getByLabel('Product link').fill(url);
  await page.getByLabel('Product link').blur();
}

test('add a second shop: compare, confirm, see both prices with the cheapest marked', async ({ page }) => {
  await watchDress(page);
  const item = page.locator('li.item').first();
  await expect(item.locator('.offers')).toBeHidden();

  await addOtherShop(page, stack.shopBase + '/other-dress');
  await expect(page.locator('#match')).toContainText('Same item: the barcode matches.');
  await expect(page.locator('#target-row')).toBeHidden();
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();

  await expect(page.locator('#list-msg')).toContainText('Shop added');
  const rows = item.locator('.offers li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('€169.99');
  await expect(rows.first()).toContainText('cheapest');
  await expect(rows.nth(1)).toContainText('€179.99');
  await expect(item.locator('.now')).toHaveText('€169.99');
  await expect(item.locator('.name')).toHaveCount(1);
});

test('the add button stays disabled until the comparison is on screen, and an unrelated page is warned about', async ({ page }) => {
  await watchDress(page);
  await page.locator('li.item').first().getByRole('button', { name: 'Add another shop' }).click();
  const confirm = page.getByRole('button', { name: 'Yes, this is the same item: add this shop' });
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Product link').fill(stack.shopBase + '/odd-dress');
  await page.getByLabel('Product link').blur();
  await expect(page.locator('#match')).toContainText('does not look like the same item');
  await expect(page.locator('#match')).toContainText('brand differs');
  await expect(page.locator('#match')).toHaveClass(/unlikely/);
  await expect(confirm).toBeEnabled();
  // Changing the link invalidates the comparison until it is looked up again.
  await page.getByLabel('Product link').fill(stack.shopBase + '/other-dress');
  await expect(confirm).toBeDisabled();
});

test('a shop that refuses the server is named in the message, for a new item and for another shop', async ({ page }) => {
  await watchDress(page);
  await addOtherShop(page, stack.shopBase + '/blocked');
  await expect(page.locator('#add-msg')).toContainText('The shop refused to show this page to the server (HTTP 403)');
  await expect(page.locator('#add-msg')).not.toContainText('Something went wrong');
  await expect(page.getByRole('button', { name: 'Yes, this is the same item: add this shop' })).toBeDisabled();
  await page.getByLabel('What is this link?').selectOption('');
  await page.getByLabel('Product link').fill(stack.shopBase + '/blocked?again');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.locator('#add-msg')).toContainText('HTTP 403');
});

test('a link whose size does not exist at the other shop explains the sizes and adds nothing', async ({ page }) => {
  await watchDress(page);
  await addOtherShop(page, stack.shopBase + '/jeans');
  await expect(page.locator('#add-msg')).toContainText('Size "36" not found');
  await expect(page.getByRole('button', { name: 'Yes, this is the same item: add this shop' })).toBeDisabled();
  await expect(page.locator('li.item .offers')).toBeHidden();
});

test('a price drop at the second shop alerts with that shop, and the item shows it at target', async ({ page }) => {
  await watchDress(page);
  await addOtherShop(page, stack.shopBase + '/other-dress');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  const item = page.locator('li.item').first();
  await expect(item.locator('.offers li')).toHaveCount(2);
  await expect(item.locator('.status')).toHaveText(/off|watching/);

  stack.shop.otherPrice = '119.00';
  const before = stack.pushes.length;
  await item.getByRole('button', { name: 'Check now' }).click();
  await expect(page.locator('#list-msg')).toHaveText('Target reached, alert sent.');
  await expect.poll(() => stack.pushes.length).toBe(before + 1);
  expect(stack.pushes.at(-1).click).toBe(stack.shopBase + '/other-dress');
  expect(stack.pushes.at(-1).title).toContain('€119.00');
  await expect(item.locator('.now')).toHaveText('€119.00');
  await expect(item.locator('.status')).toHaveText('alerted');
  await expect(item.locator('.offers li').first()).toContainText('at target');
  await expect(item.getByRole('link', { name: 'Open shop' })).toHaveAttribute('href', stack.shopBase + '/other-dress');
});

test('when the cheaper shop sells the size out, the other shop is the price shown and no alert is sent', async ({ page }) => {
  await watchDress(page, { target: '100' });
  await addOtherShop(page, stack.shopBase + '/other-dress');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  const item = page.locator('li.item').first();
  stack.shop.otherOutOfStock = ['36'];
  stack.shop.otherPrice = '50.00';
  const before = stack.pushes.length;
  await item.getByRole('button', { name: 'Check now' }).click();
  await expect(item.locator('.offers li').first()).toContainText('€179.99');
  await expect(item.locator('.offers li').nth(1)).toContainText('sold out');
  expect(stack.pushes.length).toBe(before);
});

test('remove one shop, then the last one cannot be removed from the shop list', async ({ page }) => {
  await watchDress(page);
  await addOtherShop(page, stack.shopBase + '/other-dress');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  const item = page.locator('li.item').first();
  const rows = item.locator('.offers li');
  await expect(rows).toHaveCount(2);
  await rows.first().getByRole('button', { name: /^Remove/ }).click();
  await rows.first().getByRole('button', { name: 'Really remove?' }).click();
  await expect(item.locator('.offers')).toBeHidden(); // one shop left: the plain card again
  await expect(page.locator('li.item')).toHaveCount(1);
  await expect(item.locator('.now')).toHaveText('€179.99');
});

test('a link shared while items exist can be attached to an item from the form', async ({ page }) => {
  await watchDress(page);
  await page.goto(`${stack.base}/add?url=${encodeURIComponent(stack.shopBase + '/other-dress')}`);
  await expect(page.locator('#preview')).toContainText('Cocktailjurk');
  const select = page.getByLabel('What is this link?');
  await expect(select.locator('option')).toHaveCount(2);
  await select.selectOption({ index: 1 });
  await expect(page.locator('#match')).toContainText('Same item');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  await expect(page.locator('li.item').first().locator('.offers li')).toHaveCount(2);
});

test('Add another shop offers a found candidate and search links; one tap checks it, then confirm adds it', async ({ page }) => {
  await watchDress(page);
  await page.locator('li.item').first().getByRole('button', { name: 'Add another shop' }).click();
  const cand = page.locator('#finder-candidates li');
  await expect(cand).toHaveCount(1);
  await expect(cand).toContainText('Swing Cocktailjurk');
  await expect(cand).toContainText('same barcode');
  const links = page.locator('#finder-links a');
  await expect(links).toHaveCount(3);
  await expect(links.first()).toHaveAttribute('href', /zalando\.be\/catalogus\/\?q=Swing%20cocktailjurk/);
  await expect(links.first()).toHaveAttribute('target', '_blank');
  await cand.getByRole('button', { name: /Check Swing Cocktailjurk/ }).click();
  await expect(page.getByLabel('Product link')).toHaveValue(stack.shopBase + '/other-dress');
  await expect(page.locator('#match')).toContainText('Same item: the barcode matches.');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  await expect(page.locator('li.item').first().locator('.offers li')).toHaveCount(2);
});

test('a new link that matches a tracked item is offered as another shop for it in one tap', async ({ page }) => {
  await watchDress(page);
  await page.goto(`${stack.base}/add?url=${encodeURIComponent(stack.shopBase + '/other-dress')}`);
  const box = page.locator('#similar');
  await expect(box).toContainText('You may already track this item');
  await expect(box).toContainText('same barcode');
  await box.getByRole('button', { name: /Add as another shop for/ }).click();
  await expect(box).toBeHidden();
  await expect(page.getByLabel('What is this link?')).not.toHaveValue('');
  await expect(page.locator('#match')).toContainText('Same item');
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  await expect(page.locator('li.item')).toHaveCount(1);
  await expect(page.locator('li.item .offers li')).toHaveCount(2);
});

test('an unrelated new link shows no suggestion and stays a new item', async ({ page }) => {
  await watchDress(page);
  await page.goto(`${stack.base}/add?url=${encodeURIComponent(stack.shopBase + '/jeans')}`);
  await expect(page.locator('#preview')).toContainText('JACK & JONES');
  await expect(page.locator('#similar')).toBeHidden();
});

test('the multi-shop card and the attach form have no accessibility violations', async ({ page }) => {
  await watchDress(page);
  await addOtherShop(page, stack.shopBase + '/other-dress');
  await expect(page.locator('#match')).toBeVisible();
  let results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
  await page.getByRole('button', { name: 'Yes, this is the same item: add this shop' }).click();
  await expect(page.locator('li.item .offers li')).toHaveCount(2);
  results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(results.violations).toEqual([]);
});
