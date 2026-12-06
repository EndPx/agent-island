import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { chromium, type Page } from 'playwright';
import { preview } from 'vite';
import { root, spectatorProxy } from '../apps/web/vite.config.ts';
import { openLandmark as openPanel } from './spectator-navigation.ts';

const csv = 'CSV Dialect Detective';
const token = 'Smallest Exact Token Converter';

export async function openSpectator(app: FastifyInstance) {
  const api = await app.listen({ host: '127.0.0.1', port: 0 });
  const web = await preview({ configFile: false, root, build: { outDir: 'dist/anvil' }, preview: { host: '127.0.0.1', port: 0, proxy: spectatorProxy(api) } });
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
      await page.goto(url + '/island');
      await page.getByRole('heading', { name: 'Main Island' }).waitFor();
      await openPanel(page, 'radio');
      await page.getByRole('heading', { name: 'Harbor Radio' }).waitFor();
      await openPanel(page, 'bounty-board');
      await page.getByRole('link', { name: 'Visit ' + token }).waitFor();
      await page.waitForFunction(() => document.querySelector('.network-connected'));
      assert.equal(await page.getByRole('button', { name: /wallet|connect wallet/i }).count(), 0);
      assert.equal(await page.getByText(/avatar/i).count(), 0);
      await page.screenshot({ path: folder + '/01-main-island-desktop.png', fullPage: true });
      await page.getByRole('link', { name: 'Visit ' + csv }).click();
      assert.equal(new URL(page.url()).pathname, '/bounties/' + escrow.toLowerCase());
      await page.getByRole('heading', { name: csv, exact: true }).waitFor();
      await openPanel(page, 'revisions');
      await page.getByRole('heading', { name: 'Registered revisions' }).waitFor();
      assert.ok(await page.getByText('Fixture identity').count() > 0);
      await page.locator('.identity summary').first().click();
      await page.getByText(/Local fixture profile/).first().waitFor();
      await page.screenshot({ path: folder + '/02-csv-revisions-desktop.png', fullPage: true });
      await phone.goto(page.url());
      await phone.getByRole('heading', { name: csv, exact: true }).waitFor();
      await width(phone);
      await phone.screenshot({ path: folder + '/03-csv-island-mobile.png', fullPage: true });
      await page.keyboard.press('Escape');
      await page.getByRole('link', { name: '← Main Island' }).click();
      await openPanel(page, 'bounty-board');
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
    async prize(escrow: string, status: string, screenshot?: string) {
      const pathname = '/bounties/' + escrow.toLowerCase();
      if (new URL(page.url()).pathname !== pathname) await page.goto(url + pathname);
      await openPanel(page, 'prize-desk');
      const desk = page.locator('#prize-desk');
      await desk.getByText(status, { exact: true }).waitFor();
      if (screenshot) await page.screenshot({ path: folder + '/' + screenshot, fullPage: true });
    },
    async overlap(a: string, b: string) {
      await page.goto(url + '/island');
      await openPanel(page, 'radio');
      await page.locator('#radio li').filter({ hasText: token }).getByText('Revision 2', { exact: true }).waitFor();
      await openPanel(page, 'bounty-board');
      const csvCard = page.locator('.bounty-card').filter({ hasText: csv });
      const tokenCard = page.locator('.bounty-card').filter({ hasText: token });
      await csvCard.getByText('Paid', { exact: true }).waitFor();
      await tokenCard.getByText('On-chain window open').waitFor();
      assert.equal(await csvCard.getByRole('link', { name: 'Visit ' + csv }).getAttribute('href'), '/bounties/' + a.toLowerCase());
      await page.screenshot({ path: folder + '/06-a-paid-b-open.png', fullPage: true });
      await tokenCard.getByRole('link', { name: 'Visit ' + token }).click();
      assert.equal(new URL(page.url()).pathname, '/bounties/' + b.toLowerCase());
      await page.getByText('On-chain window open').waitFor();
      await openPanel(page, 'revisions');
      await page.locator('#revisions').getByText('r2', { exact: true }).waitFor();
      await page.screenshot({ path: folder + '/07-b-revision-after-a.png', fullPage: true });
    },
    async results(b: string, expectedTx: string) {
      const pathname = '/bounties/' + b.toLowerCase();
      await page.goto(url + pathname);
      await openPanel(page, 'prize-desk');
      const desk = page.locator('#prize-desk');
      await desk.getByText('Confirmed payout', { exact: true }).waitFor();
      await desk.getByText(expectedTx, { exact: true }).waitFor();
      await desk.getByRole('link', { name: 'Winning revision 2' }).waitFor();
      const evidenceLink = await desk.getByRole('link', { name: 'Open receipt evidence' }).getAttribute('href');
      assert.equal(evidenceLink, '/v1/bounties/' + b.toLowerCase() + '/leaderboard');
      const evidence = await (await page.request.get(url + evidenceLink)).json();
      assert.equal(evidence.settlement.tx_hash, expectedTx);
      assert.equal(evidence.settlementEvidence, 'confirmed');
      await page.screenshot({ path: folder + '/08-b-final-desktop.png', fullPage: true });
      await openPanel(page, 'leaderboard');
      const rankings = page.locator('#leaderboard');
      await rankings.getByText('Smallest fully correct registered source.', { exact: true }).waitFor();
      await rankings.getByText('Missed at least one final case and was excluded from the size ranking.').waitFor();
      await page.keyboard.press('Escape');

      await phone.goto(url + pathname + '#prize-desk');
      await phone.locator('#prize-desk').getByText('Confirmed payout', { exact: true }).waitFor();
      await width(phone);
      await phone.screenshot({ path: folder + '/09-b-final-mobile.png', fullPage: true });

      const unavailable = '**/v1/config';
      await page.route(unavailable, route => route.abort());
      await page.getByText('Showing the last indexed view.', { exact: false }).waitFor();
      await page.screenshot({ path: folder + '/10-api-stale-desktop.png', fullPage: true });
      await page.unroute(unavailable);
      await page.getByRole('button', { name: 'Reconnect' }).click();
      await page.waitForFunction(() => document.querySelector('.network-connected'));
      await page.reload();
      await openPanel(page, 'prize-desk');
      await page.locator('#prize-desk').getByText(expectedTx, { exact: true }).waitFor();

      const empty = await page.context().newPage();
      await empty.route(unavailable, route => route.abort());
      await empty.goto(url + '/island');
      await empty.getByText('The local API is unavailable.', { exact: true }).waitFor();
      assert.equal(await empty.locator('.bounty-card').count(), 0);
      await empty.close();
    },
  };
}
