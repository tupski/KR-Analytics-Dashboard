import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const [initial, target] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  const origin = 'http://dashboard:3000';
  await page.route('**/*', route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  const session = {
    access_token: 'dummy.local.token', refresh_token: 'fixture',
    expires_at: Math.floor(Date.now()/1000) + 3600,
    user: { id: '11111111-1111-4111-8111-111111111111', email: 'admin@example.invalid' }
  };
  await page.context().addCookies([{
    name: 'sb-fixture-auth-token', value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
    url: origin
  }]);
  const path = origin + '/pengaturan?tab=versi';
  const button = name => page.getByRole('button', { name, exact: true });
  async function open(revision, action) {
    for (let n=0; n<60; n++) {
      try {
        await page.goto(path, {timeout: 8000, waitUntil: 'domcontentloaded'});
        await page.getByText(revision, {exact:true}).waitFor({timeout: 2500});
        if (await button(action).isEnabled()) return;
      } catch { /* Dashboard replacement interrupts navigation. */ }
      await delay(1000);
    }
    throw Error('Expected ' + action + ' on ' + revision + ' at ' + page.url() + ': ' +
      (await page.locator('body').innerText()).slice(-360));
  }
  async function click(name, revision) {
    const dialog = page.waitForEvent('dialog', {timeout: 10000});
    const clicked = button(name).click({timeout: 15000});
    const confirm = await dialog;
    assert.equal(confirm.type(), 'confirm');
    assert.ok(confirm.message().includes(revision));
    await confirm.accept();
    await clicked;
    console.log('Chromium confirmed', name, revision);
  }
  await open(initial, 'Update');
  assert.ok(await button('Rollback').isDisabled());
  await click('Update', target);
  await open(target, 'Rollback');
  await click('Rollback', initial);
  await open(initial, 'Update');
  assert.ok(await page.getByText('Pergantian berhasil.', {exact:true}).isVisible());
  console.log('Browser update and rollback passed');
} finally {
  await browser.close();
}
