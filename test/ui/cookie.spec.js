import os from 'node:os';
import { test, expect } from '@playwright/test';
import { startStack, PASSWORD } from './helpers.js';

// COOKIE_SECURE=true over plain http: the browser drops the Secure cookie.
// The page must say so instead of silently showing the sign-in form again.
// Browsers treat 127.0.0.1 as secure, so this needs a real network address.
const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

let stack;
test.beforeAll(async () => { if (lanIp) stack = await startStack({ COOKIE_SECURE: 'true' }, { host: lanIp }); });
test.afterAll(() => stack?.stop());

test('a Secure cookie over http is explained, not swallowed', async ({ page }) => {
  test.skip(!lanIp, 'no non-loopback IPv4 address on this machine');
  await page.goto(stack.base + '/');
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('#login-msg')).toContainText('did not keep the session cookie');
  await expect(page.locator('#login-msg')).toContainText('COOKIE_SECURE must be false');
  await expect(page.locator('#tracker')).toBeHidden();
});
