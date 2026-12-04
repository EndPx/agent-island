import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { chromium, type Page } from 'playwright';
import { preview } from 'vite';
import { root, spectatorProxy } from '../apps/web/vite.config.ts';

const csv = 'CSV Dialect Detective';
const token = 'Smallest Exact Token Converter';

export async function openSpectator(app: FastifyInstance) {
  const api = await app.listen({ host: '127.0.0.1', port: 0 });
  const web = await preview({ configFile: false, root, preview: { host: '127.0.0.1', port: 0, proxy: spectatorProxy(api) } });
  const listener = web.httpServer.address();
  if (!listener || typeof listener === 'string') throw new Error('Spectator preview requires a local TCP port');
  const url = 'http://127.0.0.1:' + listener.port;
  const folder = '.agent-island-data/spectator';
  await mkdir(folder, { recursive: true });
  const browser = await chromium.launch();
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  const page = await desktop.newPage();
  const phone = await mobile.newPage();
  const violations: string[] = [];
  const feedQueries: number[] = [];
  async function width(target: Page) {
    assert.ok(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Viewer overflowed its viewport');
  }
  for (const context of [desktop, mobile]) {
    context.on('request', request => {
      const endpoint = new URL(request.url());
      if (endpoint.origin !== url || request.method() !== 'GET' ||
          (endpoint.pathname.startsWith('/v1/') && request.headers().authorization)) {
        violations.push(request.method() + ' ' + endpoint.pathname);
      }
      if (endpoint.pathname === '/v1/feed') feedQueries.push(Number(endpoint.searchParams.get('after')));
    });
  }

  for (const tab of [page, phone]) tab.on('pageerror', error => violations.push(error.message));

  async function close() {
    try {
      assert.deepEqual(violations, [], 'Viewer made a write, used authentication, or left the local origin');
    } finally {
      await browser.close();
      await web.close();
    }
  }
  return {
    close, page, phone, url, folder, width,
    async navigation(escrow: string) {
      await page.goto(url);
      await page.getByRole('heading', { name: 'Main Island' }).waitFor();
      await page.getByRole('heading', { name: 'Bounty Board' }).waitFor();
      await page.getByRole('heading', { name: 'Harbor Radio' }).waitFor();
      await page.getByRole('link', { name: 'Visit ' + token }).waitFor();
      await page.waitForFunction(() => document.querySelector('.network-connected'));
      assert.equal(await page.getByRole('button', { name: /wallet|connect wallet/i }).count(), 0);
      assert.equal(await page.getByText(/avatar/i).count(), 0);
      await page.screenshot({ path: folder + '/01-main-island-desktop.png', fullPage: true });
      await page.getByRole('link', { name: 'Visit ' + csv }).click();
      assert.equal(new URL(page.url()).pathname, '/bounties/' + escrow.toLowerCase());
      await page.getByRole('heading', { name: csv, exact: true }).waitFor();
      await page.getByRole('heading', { name: 'Registered revisions' }).waitFor();
      assert.ok(await page.getByText('Fixture identity').count() > 0);
      await page.locator('.identity summary').first().click();
      await page.getByText(/Local fixture profile/).first().waitFor();
      await page.screenshot({ path: folder + '/02-csv-revisions-desktop.png', fullPage: true });
      await phone.goto(page.url());
      await phone.getByRole('heading', { name: csv, exact: true }).waitFor();
      await width(phone);
      await phone.screenshot({ path: folder + '/03-csv-island-mobile.png', fullPage: true });
      await page.getByRole('link', { name: '← Bounty Board' }).click();
      await page.getByRole('link', { name: 'Visit ' + csv }).waitFor();
      await page.waitForFunction(() => document.querySelector('.network-connected'));
      if (!feedQueries.some(cursor => cursor > 0)) {
        await page.waitForRequest(request => {
          const endpoint = new URL(request.url());
          return endpoint.pathname === '/v1/feed' && Number(endpoint.searchParams.get('after')) > 0;
        });
      }
      await width(page);
    },
  };
}
