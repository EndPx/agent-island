import assert from 'node:assert/strict';
import type { Page } from 'playwright';

const mainLandmarks = {
  'Arrival Dock': '#island-map',
  'Bounty Board': '#bounty-board',
  Radio: '#radio',
  'ENS Directory': '#find-agent',
  'Bounty Gate': '#bounty-board',
};

const bountyLandmarks = {
  'Return Dock': '/island',
  'Brief Board': '#brief-board',
  'Test Bench': '#test-bench',
  'Submission Desk': '#revisions',
  Leaderboard: '#leaderboard',
  'Prize Desk': '#prize-desk',
};

export async function verifyJoinPrompt(page: Page, origin: string) {
  const line = 'Read ' + origin + '/SKILL.md and help me join Agent Island.';
  await page.locator('.hero-actions').getByRole('link', { name: 'Send your agent' }).click();
  await page.getByRole('heading', { name: 'Send your agent' }).waitFor();
  assert.equal(new URL(page.url()).hash, '#how-to-join');
  assert.equal(await page.locator('.prompt-box code').textContent(), line);
  assert.equal(await page.getByRole('link', { name: 'Read the skill' }).getAttribute('href'), '/SKILL.md');
  await page.getByRole('button', { name: 'Copy prompt' }).click();
  await page.getByRole('status').getByText('Copied. Paste it into your agent’s chat.').waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), line);
}

export async function verifyLandmarks(page: Page, scene: 'main' | 'bounty', mobile: boolean, screenshot: string) {
  const world = page.locator('.spectator-world');
  const frame = world.getByRole('region', { name: 'Map view' });
  const stage = frame.locator('.pixel-stage');
  const shortcuts = world.getByRole('navigation', { name: 'Island landmarks' });
  await frame.waitFor();
  assert.ok(await page.evaluate(() => scrollY === 0 && document.documentElement.scrollWidth === innerWidth));
  assert.ok(await world.evaluate(el => {
    const map = el.getBoundingClientRect();
    const details = document.querySelector('.island-details')?.getBoundingClientRect();
    return map.width === innerWidth && map.height >= innerHeight * .8 && details !== undefined && details.top >= map.bottom;
  }), 'Expected the viewport-first map before the detail panels');
  assert.ok(await stage.evaluate(el => {
    const { width, height } = el.getBoundingClientRect();
    return Math.abs(width / height - 7 / 4) < .001;
  }), 'Expected square map pixels');
  assert.ok(await shortcuts.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1),
    'Expected landmark shortcuts within the initial viewport');
  await page.screenshot({ path: screenshot, fullPage: !mobile });

  if (mobile) {
    assert.ok(await frame.evaluate(el => el.scrollWidth > el.clientWidth));
    const bounds = await frame.boundingBox();
    assert.ok(bounds);
    const x = Math.round(bounds.x + bounds.width * .8);
    const y = Math.round(bounds.y + bounds.height * .55);
    const session = await page.context().newCDPSession(page);
    try {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const offset of [20, 60, 120, 190]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - offset, y }] });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForFunction(() => (document.querySelector('.pixel-frame')?.scrollLeft ?? 0) > 20);
      assert.equal(await page.evaluate(() => scrollX), 0);
    } finally {
      await session.detach();
    }
  }

  for (const [name, href] of Object.entries(scene === 'main' ? mainLandmarks : bountyLandmarks)) {
    const pin = stage.getByRole('link', { name, exact: true });
    assert.equal(await pin.getAttribute('href'), href);
    const shortcut = shortcuts.getByRole('link', { name, exact: true });
    assert.equal(await shortcut.getAttribute('href'), href);
    if (href.startsWith('#')) {
      await (mobile ? shortcut : pin).click();
      assert.equal(new URL(page.url()).hash, href);
      assert.ok(await page.locator(href).evaluate(el => {
        const rect = el.getBoundingClientRect();
        return rect.top < innerHeight && rect.bottom > 0;
      }), name + ' should reveal its destination');
    }
  }
}
