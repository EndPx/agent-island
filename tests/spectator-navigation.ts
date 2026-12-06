import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright';

const mainLandmarks = [
  ['bounty-board', 'Bounty Board', 'Bounty Board', 'board'],
  ['radio', 'Radio', 'Harbor Radio', 'radio'],
  ['find-agent', 'ENS Directory', 'ENS Directory'],
] as const;

const bountyLandmarks = [
  ['brief-board', 'Brief Board', 'Brief Board'],
  ['test-bench', 'Test Bench', 'Public Test Bench'],
  ['revisions', 'Submission Desk', 'Submission Desk'],
  ['leaderboard', 'Leaderboard', 'Leaderboard', 'leaderboard'],
  ['prize-desk', 'Prize Desk', 'Prize Desk'],
] as const;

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

export async function openLandmark(page: Page, id: string) {
  const dialog = page.getByRole('dialog');
  if (new URL(page.url()).hash === '#' + id && await dialog.isVisible()) return dialog;
  if (await dialog.isVisible()) await closeLandmark(page);
  await page.locator('#shortcut-' + id).click();
  await dialog.waitFor();
  return dialog;
}

export async function closeLandmark(page: Page) {
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}

export async function assertViewport(page: Page) {
  assert.ok(await page.evaluate(() => scrollX === 0 && scrollY === 0 &&
    document.documentElement.scrollWidth === innerWidth && document.documentElement.scrollHeight === innerHeight),
  'The spectator document should have no horizontal or vertical overflow');
}

async function swipeMap(page: Page, frame: Locator) {
  const bounds = await frame.boundingBox();
  assert.ok(bounds);
  const before = await frame.evaluate(el => el.scrollLeft);
  const x = Math.round(bounds.x + bounds.width * .8);
  const y = Math.round(bounds.y + bounds.height * .55);
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const offset of [20, 60, 120, 190]) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x - offset, y }] });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForFunction(left => Math.abs((document.querySelector('.pixel-frame')?.scrollLeft ?? 0) - left) > 20, before);
    await frame.evaluate(el => new Promise<void>(resolve => {
      let last = el.scrollLeft;
      let stable = 0;
      const sample = () => {
        stable = el.scrollLeft === last ? stable + 1 : 0;
        last = el.scrollLeft;
        if (stable === 8) resolve();
        else requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    }));
  } finally {
    await session.detach();
  }
  await assertViewport(page);
}

export async function verifyLandmarks(page: Page, scene: 'main' | 'bounty', mobile: boolean, screenshot: string) {
  const world = page.locator('.spectator-app');
  const frame = world.getByRole('region', { name: 'Map view' });
  const stage = frame.locator('.pixel-stage');
  const shortcuts = world.getByRole('navigation', { name: 'Island landmarks' });
  await frame.waitFor();
  await world.locator('.network-connected, .network-stale').waitFor();
  await assertViewport(page);
  assert.ok(await frame.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.left === 0 && rect.top === 0 && rect.width === innerWidth && rect.height === innerHeight;
  }), 'Expected the map to fill the viewport');
  assert.ok(await stage.evaluate(el => {
    const { width, height } = el.getBoundingClientRect();
    return Math.abs(width / height - 7 / 4) < .001;
  }), 'Expected square map pixels');
  assert.ok(await shortcuts.evaluate(el => el.getBoundingClientRect().bottom <= innerHeight),
    'Expected the landmark shortcuts within the viewport');
  await page.screenshot({ path: screenshot });

  if (mobile) {
    const startingPin = stage.getByRole('link', { name: scene === 'main' ? 'Radio' : 'Leaderboard', exact: true });
    assert.ok(await startingPin.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 80 && rect.bottom < innerHeight * .6;
    }), 'Expected a useful landmark in the initial mobile framing');
  }

  for (const [id, pinName, title, capture] of scene === 'main' ? mainLandmarks : bountyLandmarks) {
    const pin = stage.getByRole('link', { name: pinName, exact: true });
    const shortcut = shortcuts.locator('#shortcut-' + id);
    assert.equal(await pin.getAttribute('href'), '#' + id);
    const position = await frame.evaluate(el => [el.scrollLeft, el.scrollTop]);
    if (mobile) await shortcut.tap();
    else {
      await shortcut.focus();
      await page.keyboard.press('Enter');
    }
    const panel = page.getByRole('dialog', { name: title });
    await panel.waitFor();
    assert.equal(new URL(page.url()).hash, '#' + id);
    assert.equal(await page.locator('.landmark-panel[open]').count(), 1);
    const close = panel.getByRole('button', { name: 'Close', exact: true });
    assert.equal(await close.evaluate(el => el === document.activeElement), true);
    assert.ok(await panel.evaluate((el, handset) => {
      const rect = el.getBoundingClientRect();
      return handset ? rect.width === innerWidth && rect.bottom === innerHeight && rect.top > 0 :
        rect.width < innerWidth * .6 && rect.right > innerWidth - 25 && rect.top < 25;
    }, mobile));
    if (capture) await page.screenshot({ path: screenshot.replace(/\.png$/, '-' + capture + '.png') });
    if (mobile) await close.tap();
    else {
      await page.keyboard.press('Tab');
      assert.ok(await panel.evaluate(el => el.contains(document.activeElement)), 'Tab should stay inside the open dialog');
      await page.keyboard.press('Escape');
    }
    await panel.waitFor({ state: 'hidden' });
    assert.equal(await shortcut.evaluate(el => el === document.activeElement), true, 'Expected focus to return to the landmark shortcut');
    assert.deepEqual(await frame.evaluate(el => [el.scrollLeft, el.scrollTop]), position, 'Closing a panel should not move the camera');
    assert.equal(new URL(page.url()).hash, '');
    await assertViewport(page);
  }

  const [fragment, , title] = scene === 'main' ? mainLandmarks[1] : bountyLandmarks[3];
  if (mobile) {
    await swipeMap(page, frame);
    const position = await frame.evaluate(el => [el.scrollLeft, el.scrollTop]);
    await openLandmark(page, fragment);
    await closeLandmark(page);
    assert.deepEqual(await frame.evaluate(el => [el.scrollLeft, el.scrollTop]), position, 'Expected the panned camera to be preserved');
  }
  const pin = stage.getByRole('link', { name: scene === 'main' ? 'Bounty Gate' : 'Leaderboard', exact: true });
  await pin.click();
  await page.getByRole('dialog', { name: scene === 'main' ? 'Bounty Board' : 'Leaderboard' }).waitFor();
  await closeLandmark(page);
  assert.equal(await pin.evaluate(el => el === document.activeElement), true, 'Expected focus to return to the map pin');

  await openLandmark(page, fragment);
  await page.reload();
  await page.getByRole('dialog', { name: title }).waitFor();
  assert.equal(new URL(page.url()).hash, '#' + fragment, 'The panel should survive a deep-link reload');
  await closeLandmark(page);
  await assertViewport(page);
}
