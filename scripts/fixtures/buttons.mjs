import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const [initial, target] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  // Surface browser-side failures in the CI log; a stuck panel otherwise
  // leaves no evidence whether hydration, a request, or the server hung.
  page.on('console', msg => {
    if (msg.type() === 'error' || msg.type() === 'warning')
      console.log('[browser]', msg.type(), msg.text().slice(0, 300));
  });
  page.on('pageerror', err => console.log('[browser] pageerror', String(err).slice(0, 500)));
  page.on('requestfailed', req =>
    console.log('[browser] requestfailed', req.method(), req.url(), req.failure()?.errorText));
  page.on('response', res => {
    if (res.status() >= 400)
      console.log('[browser] http', res.status(), res.request().method(), res.url());
  });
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
    // Bounded by wall clock, not attempt count: isEnabled() on a missing
    // button otherwise waits out Playwright's 30s default per attempt,
    // turning one stuck panel into a ~30 minute silent CI failure.
    //
    // Once the expected revision is serving the page, wait on that same
    // page for the button to become enabled instead of reloading: the
    // panel needs hydration plus a server action, which can take longer
    // than a short isEnabled() window on a loaded CI runner, and every
    // reload restarts that work (plus sidebar RSC prefetches and the
    // offline GitHub indicator check), so reloading starves the panel
    // and the button never becomes enabled. Reload only when the wrong
    // revision is serving, navigation is interrupted by a dashboard
    // replacement, or a generous slice expires without enabling.
    const deadline = Date.now() + 300_000;
    let lastState = '';
    while (Date.now() < deadline) {
      try {
        await page.goto(path, {timeout: 8000, waitUntil: 'domcontentloaded'});
        await page.getByText(revision, {exact:true}).waitFor({timeout: 2500});
        const slice = Math.min(Date.now() + 30_000, deadline);
        while (Date.now() < slice) {
          if (await button(action).count() &&
              await button(action).isEnabled({timeout: 1000}).catch(() => false)) return;
          const state = (await page.locator('body').innerText().catch(() => '')).slice(-200);
          if (state !== lastState) {
            lastState = state;
            console.log('[buttons] waiting for', action, 'on', revision.slice(0, 12),
              ':', state.replace(/\n+/g, ' | '));
          }
          await delay(500);
        }
      } catch { /* Dashboard replacement interrupts navigation. */ }
      const state = (await page.locator('body').innerText().catch(() => '')).slice(-200);
      if (state !== lastState) {
        lastState = state;
        console.log('[buttons] waiting for', action, 'on', revision.slice(0, 12),
          ':', state.replace(/\n+/g, ' | '));
      }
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
    // Wait until the panel reports the switch is running before navigating:
    // the update POST is a server action queued behind the GitHub
    // indicator check, and reloading immediately aborts it before it is
    // dispatched, so the agent never receives the switch request.
    await page.getByText(/Pergantian versi berlangsung|Pergantian berhasil/)
      .waitFor({timeout: 30000});
    console.log('Chromium confirmed', name, revision);
  }
  await open(initial, 'Update');
  assert.ok(await button('Rollback').isDisabled({timeout: 5000}));
  await click('Update', target);
  await open(target, 'Rollback');
  await click('Rollback', initial);
  await open(initial, 'Update');
  assert.ok(await page.getByText('Pergantian berhasil.', {exact:true}).isVisible());
  console.log('Browser update and rollback passed');
} finally {
  await browser.close();
}
