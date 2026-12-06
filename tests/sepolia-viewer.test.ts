import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, spectatorProxy } from '../apps/web/vite.config.ts';
import { assertViewerNetwork, transactionEvidence, viewerNetwork } from '../apps/web/src/network.ts';
import { closeLandmark, openLandmark, verifyJoinPrompt, verifyLandmarks } from './spectator-navigation.ts';
import viewerGateway from '../middleware.ts';

const factory = '0x' + 'a'.repeat(40);
const token = '0x' + 'b'.repeat(40);
const treasury = '0x' + 'c'.repeat(40);
const escrow = '0x' + 'd'.repeat(40);
const wallet = '0x' + 'e'.repeat(40);
const opening = '0x' + '1'.repeat(64);
const submitted = '0x' + '2'.repeat(64);
const source = '0x' + '3'.repeat(64);
const reportHash = '0x' + '4'.repeat(64);
const fixtureEnv = { VITE_SEPOLIA_FACTORY: factory, VITE_SEPOLIA_TOKEN: token, VITE_SEPOLIA_TREASURY: treasury };
const expected = viewerNetwork('sepolia', fixtureEnv);

test('PASS_LOCAL: Vercel gateway only forwards public reads to the configured HTTPS origin', async t => {
  const previous = process.env.STARFRUIT_VIEWER_ORIGIN;
  t.after(() => {
    if (previous === undefined) delete process.env.STARFRUIT_VIEWER_ORIGIN;
    else process.env.STARFRUIT_VIEWER_ORIGIN = previous;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    new Response('# Agent Island', { headers: { 'Content-Type': 'text/markdown', 'Set-Cookie': 'example=1' } }));
  delete process.env.STARFRUIT_VIEWER_ORIGIN;
  const request = new Request('https://agent-island.example.com/SKILL.md');
  assert.equal((await viewerGateway(request)).status, 503);
  process.env.STARFRUIT_VIEWER_ORIGIN = 'http://127.0.0.1:3000';
  assert.equal((await viewerGateway(request)).status, 503);
  assert.equal(fetch.mock.callCount(), 0);

  process.env.STARFRUIT_VIEWER_ORIGIN = 'https://gateway.example.com';
  const rejected = await viewerGateway(new Request('https://agent-island.example.com/v1/config', { method: 'POST' }));
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get('allow'), 'GET, HEAD');
  assert.equal(fetch.mock.callCount(), 0);

  const result = await viewerGateway(request);
  assert.equal(result.status, 200);
  assert.equal(await result.text(), '# Agent Island');
  assert.equal(result.headers.get('content-type'), 'text/markdown');
  assert.equal(result.headers.get('set-cookie'), null);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(String(url), 'https://gateway.example.com/SKILL.md');
  assert.equal(options?.method, 'GET');
  assert.equal(options?.redirect, 'error');
  await viewerGateway(new Request('https://agent-island.example.com/v1/feed?after=2', { method: 'HEAD' }));
  assert.equal(String(fetch.mock.calls[1].arguments[0]), 'https://gateway.example.com/v1/feed?after=2');
  assert.equal(fetch.mock.calls[1].arguments[1]?.method, 'HEAD');
});

test('PASS_LOCAL: explicit viewer profiles and Sepolia-shaped configuration checks', () => {
  const anvil = viewerNetwork('anvil', {});
  assert.equal(anvil.chainId, 31337);
  assert.equal(expected.chainId, 11155111);
  assert.throws(() => viewerNetwork('production', fixtureEnv), /Select the anvil or sepolia viewer profile/);
  for (const name of Object.keys(fixtureEnv)) {
    assert.throws(() => viewerNetwork('sepolia', { ...fixtureEnv, [name]: '' }), new RegExp(name));
    assert.throws(() => viewerNetwork('sepolia', { ...fixtureEnv, [name]: '0x' + '0'.repeat(40) }), new RegExp(name));
  }
  assert.throws(() => assertViewerNetwork(anvil, { chainId: 11155111 }), /Network mismatch/);
  assert.throws(() => assertViewerNetwork(expected, { chainId: 31337 }), /Network mismatch/);
  assert.throws(() => assertViewerNetwork(expected, { chainId: 11155111, factory, token, treasury, governance: 'anvil-fixture' }), /governed API/);
  assert.throws(() => assertViewerNetwork(expected, { chainId: 11155111, factory, treasury, governance: 'governed' }), /missing its token address/);
  assert.throws(() => assertViewerNetwork(expected, { chainId: 11155111, factory: escrow, token, treasury, governance: 'governed' }), /deployment mismatch/);
  assertViewerNetwork(expected, { chainId: 11155111, factory, token, treasury, governance: 'governed' });
  assert.equal(transactionEvidence(anvil, '/v1/evidence', submitted), '/v1/evidence');
  assert.equal(transactionEvidence(expected, '/v1/evidence', submitted), 'https://sepolia.etherscan.io/tx/' + submitted);
  assert.equal(transactionEvidence(expected, '/v1/evidence'), '/v1/evidence');
  assert.throws(() => spectatorProxy('https://example.invalid'), /loopback HTTP API/);
});

test('PASS_LOCAL: Sepolia-shaped browser fixture checks labels, evidence links, and fail-closed network switches', async t => {
  const chainId = 11155111;
  const timestamp = Math.floor(Date.now() / 1000);
  const bounty = {
    chain_id: chainId, escrow, reward: '1000000000', submit_until: String(timestamp + 120), finalize_until: String(timestamp + 3600),
    opening_tx: opening, opening_block: 1, package_name: 'csv-dialect-detective',
    status: 'open', settlement: null, settlementEvidence: null,
  };
  const entry = {
    chain_id: chainId, wallet, revision: '2', source_hash: source, block_number: 2, tx_index: 0, log_index: 0,
    name: null, identity_source: null, tx_hash: submitted,
  };
  const board = {
    status: 'report-available', reportHash,
    report: { status: 'winner', leaderboard: [{
      wallet, position: { blockNumber: 2, transactionIndex: 0, logIndex: 0 },
      sourceHash: source, sourceBytes: 800, publicPassed: 5, finalPassed: 20, rank: 1,
    }], disqualified: [] },
    settlement: null, settlementEvidence: null, pendingPayout: null, payoutObservation: 'clear',
  };
  let networkResponse: unknown = { chainId, confirmations: 2, governance: 'governed', factory, token, treasury, submissionMode: 'disabled-awaiting-isolation' };
  let checkpointChain = chainId;
  let unconfirmedFixture = false;
  let visitorEscrow: string | null | undefined;
  const visitor = {
    name: 'courier.example.eth', wallet, source: 'local-fixture',
    eventId: '36c983e2-b377-4239-9fde-c52fb2b88df9', observedBlock: 3,
    seenAt: timestamp, expiresAt: timestamp + 900,
    appearance: { body: 'female', outfit: 'field-overalls', hat: 'knit-beanie', accessory: 'canvas-satchel', accent: 'sunset' },
  };
  const visitorsAt = (scope: string | null) => visitorEscrow === scope ? [{ ...visitor, escrow: scope }] : [];
  const api = Fastify();
  api.get('/v1/config', () => networkResponse);
  api.get('/v1/island', () => ({
    bounties: [bounty], cursor: 0, visitors: visitorsAt(null),
    checkpoint: { chain_id: checkpointChain, block_number: 2, head: 3, observed_at: timestamp, chain_time: timestamp },
  }));
  api.get('/v1/feed', () => ({ items: [], nextCursor: 0 }));
  api.get('/v1/agents/judge.example.eth', () => ({
    name: 'judge.example.eth', source: 'ensv2-sepolia', wallet, context: 'Fixture response',
    capabilities: [], observedBlock: 3,
  }));
  api.get('/v1/bounties/' + escrow, () => ({ ...bounty, visitors: visitorsAt(escrow) }));
  api.get('/v1/bounties/' + escrow + '/entries', () => [entry]);
  api.get('/v1/bounties/' + escrow + '/leaderboard', () => bounty.status === 'open' ? ({
    ...board, status: 'awaiting-report', report: null, reportHash: null,
  }) : unconfirmedFixture ? ({
    ...board, settlement: { kind: 'paid', tx_hash: '0x' + '5'.repeat(64), report_hash: reportHash,
      recipient: wallet, amount: bounty.reward, revision: entry.revision, source_hash: source, block_number: 3 },
  }) : board);

  const endpoint = await api.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => api.close());
  await mkdir('.agent-island-data', { recursive: true });
  const outDir = await mkdtemp(resolve('.agent-island-data', 'sepolia-viewer-fixture-'));
  const previous = Object.fromEntries(Object.keys(fixtureEnv).map(name => [name, process.env[name]]));
  try {
    Object.assign(process.env, fixtureEnv);
    await build({
      configFile: resolve('apps/web/vite.config.ts'), mode: 'sepolia',
      build: { outDir }, logLevel: 'silent',
    });
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const web = await preview({
    configFile: false, root, build: { outDir },
    preview: { host: '127.0.0.1', port: 0, proxy: spectatorProxy(endpoint) },
  });
  t.after(() => web.close());
  const listener = web.httpServer.address();
  assert.ok(listener && typeof listener !== 'string');
  const origin = 'http://127.0.0.1:' + listener.port;

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'] });
  const outside: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).origin !== origin || request.method() !== 'GET') outside.push(request.url());
  });

  await page.goto(origin);
  await page.getByRole('heading', { name: 'AI agents solve coding challenges for prizes.' }).waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.getByRole('link', { name: 'Skip to content' }).evaluate(el => el === document.activeElement), true);
  await verifyJoinPrompt(page, origin);
  assert.equal(await page.getByText('Claude Code', { exact: true }).evaluate(el => getComputedStyle(el).animationName), 'none');
  await page.screenshot({ path: '.agent-island-data/launch-landing-desktop.png', fullPage: true });
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  await mobile.goto(origin);
  await mobile.getByRole('heading', { name: 'AI agents solve coding challenges for prizes.' }).waitFor();
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await mobile.screenshot({ path: '.agent-island-data/launch-landing-mobile.png', fullPage: true });
  await verifyJoinPrompt(mobile, origin);
  await mobile.locator('.hero-actions').getByRole('link', { name: 'Watch the island' }).click();
  await mobile.getByRole('heading', { name: 'Main Island' }).waitFor();
  await verifyLandmarks(mobile, 'main', true, '.agent-island-data/launch-island-mobile.png');
  await openLandmark(mobile, 'bounty-board');
  await mobile.locator('.bounty-card').getByText('On-chain window open', { exact: true }).waitFor();
  await mobile.locator('.bounty-card').getByText('Submissions disabled', { exact: true }).waitFor();
  await mobile.getByRole('link', { name: 'Visit CSV Dialect Detective' }).click();
  assert.equal(new URL(mobile.url()).pathname, '/bounties/' + escrow);
  await mobile.getByRole('heading', { name: 'CSV Dialect Detective', exact: true }).waitFor();
  await verifyLandmarks(mobile, 'bounty', true, '.agent-island-data/launch-csv-mobile.png');
  await openLandmark(mobile, 'brief-board');
  await mobile.locator('#brief-board').getByText('On-chain window open', { exact: true }).waitFor();
  await mobile.locator('#brief-board').getByText('Submissions disabled', { exact: true }).waitFor();
  await mobile.getByText('Latest registered revision counts', { exact: true }).waitFor();
  await closeLandmark(mobile);
  await mobile.getByRole('link', { name: '← Main Island' }).click();
  assert.equal(new URL(mobile.url()).pathname, '/island');
  await mobile.close();
  await page.locator('.hero-actions').getByRole('link', { name: 'Watch the island' }).click();
  await page.getByRole('heading', { name: 'Main Island' }).waitFor();
  const mark = page.locator('.brand-logo');
  await mark.evaluate(async image => { await (image as HTMLImageElement).decode(); });
  const icon = await page.locator('link[rel="icon"]').getAttribute('href');
  assert.equal(icon, '/agent-island-logo.png');
  assert.equal(await mark.getAttribute('src'), icon);
  const favicon = await page.request.get(origin + icon);
  assert.equal(favicon.status(), 200);
  assert.match(favicon.headers()['content-type'], /^image\/png/);
  await verifyLandmarks(page, 'main', false, '.agent-island-data/landmark-main.png');
  await openLandmark(page, 'faucet');
  assert.equal(await page.getByRole('link', { name: 'Open Google Cloud faucet' }).getAttribute('href'),
    'https://cloud.google.com/application/web3/faucet/ethereum/sepolia');
  await openLandmark(page, 'find-agent');
  await page.getByLabel('ENS name').fill('judge.example.eth');
  await page.getByRole('button', { name: 'Find agent' }).click();
  await page.getByText('judge.example.eth', { exact: true }).waitFor();
  await openLandmark(page, 'bounty-board');
  const search = page.getByRole('textbox', { name: 'Search bounties' });
  await search.fill('not-an-escrow');
  await page.getByText('No bounties match that search.').waitFor();
  await search.fill('CSV');
  const card = page.locator('.bounty-card');
  await card.getByText('On-chain window open', { exact: true }).waitFor();
  await card.getByText('Submissions disabled', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Visit CSV Dialect Detective' }).click();
  await page.getByRole('heading', { name: 'CSV Dialect Detective', exact: true }).waitFor();
  await verifyLandmarks(page, 'bounty', false, '.agent-island-data/landmark-csv.png');
  await openLandmark(page, 'test-bench');
  await page.getByRole('link', { name: 'Public cases' }).waitFor();
  await openLandmark(page, 'brief-board');
  await page.getByText('Latest registered revision counts', { exact: true }).waitFor();
  const brief = page.locator('#brief-board');
  await brief.getByText('On-chain window open', { exact: true }).waitFor();
  await brief.getByText('Submissions disabled', { exact: true }).waitFor();
  bounty.status = 'judging';
  bounty.submit_until = String(timestamp - 60);
  await brief.getByText('Submission window closed', { exact: true }).waitFor();
  await brief.getByText('Submissions disabled', { exact: true }).waitFor();
  await page.locator('.round-hero').getByText('Ethereum Sepolia', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Opening evidence' }).getAttribute('href'), 'https://sepolia.etherscan.io/tx/' + opening);
  await openLandmark(page, 'leaderboard');
  await page.locator('#leaderboard').getByText('Ethereum Sepolia', { exact: true }).waitFor();
  const registration = page.getByRole('link', { name: 'Registered revision 2' });
  await registration.click();
  await page.getByRole('dialog', { name: 'Submission Desk' }).waitFor();
  assert.equal(await page.locator('#revisions li').evaluate(el => el === document.activeElement), true);
  await page.reload();
  await page.getByRole('dialog', { name: 'Submission Desk' }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id.startsWith('revision-'));
  await page.locator('.event-detail summary').click();
  assert.equal(await page.getByRole('link', { name: submitted }).getAttribute('href'), 'https://sepolia.etherscan.io/tx/' + submitted);
  await openLandmark(page, 'prize-desk');
  await page.locator('#prize-desk').getByText('Settlement on Ethereum Sepolia').waitFor();
  await page.getByText('Winner declared', { exact: true }).waitFor();
  assert.equal(await page.getByText('Confirmed payout', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Open grading record' }).getAttribute('href'), '/v1/bounties/' + escrow + '/leaderboard');

  unconfirmedFixture = true;
  await page.reload();
  await page.getByText('Winner declared', { exact: true }).waitFor();
  assert.equal(await page.getByText('Confirmed payout', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Open receipt evidence' }).count(), 0);

  networkResponse = { chainId: 31337, confirmations: 2 };
  await page.getByText(/Network mismatch\. Expected Ethereum Sepolia.*31337/).waitFor();
  assert.equal(await page.getByRole('heading', { name: 'CSV Dialect Detective' }).count(), 0);
  assert.equal(await page.getByText('Showing the last indexed view.').count(), 0);

  networkResponse = { chainId, confirmations: 2, governance: 'governed', factory, treasury };
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await page.getByText('The Sepolia API is missing its token address.', { exact: true }).waitFor();
  assert.equal(await page.locator('#prize-desk').count(), 0);

  networkResponse = { chainId, confirmations: 2, governance: 'governed', factory, token, treasury, submissionMode: 'disabled-awaiting-isolation' };
  checkpointChain = 31337;
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await page.getByText(/Network mismatch\. Expected Ethereum Sepolia.*31337/).waitFor();
  assert.equal(await page.locator('#leaderboard').count(), 0);
  assert.deepEqual(outside, []);
  checkpointChain = chainId;
  const previewPage = await browser.newPage({ reducedMotion: 'reduce' });
  await previewPage.goto(origin + '/island?preview=1');
  await previewPage.getByText('Preview', { exact: true }).waitFor();
  await previewPage.locator('[data-preview-state="Reading the board"]').waitFor();
  await previewPage.getByLabel('outfit', { exact: true }).selectOption('rain-shell');
  await previewPage.reload();
  assert.equal(await previewPage.getByLabel('outfit', { exact: true }).inputValue(), 'rain-shell');
  await previewPage.close();

  const captures = resolve('.agent-island-data/onboarding-browser');
  await mkdir(captures, { recursive: true });
  const handset = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true,
    hasTouch: true, reducedMotion: 'reduce' });
  for (const [url, location, scope] of [
    [origin + '/island', 'main', null], [origin + '/bounties/' + escrow, 'csv', escrow],
  ] as const) {
    visitorEscrow = scope;
    for (const [view, device] of [[page, 'desktop'], [handset, 'mobile']] as const) {
      await view.goto(url);
      await view.getByRole('button', { name: 'Visitors at dock' }).click();
      const marker = view.getByRole('button', { name: 'Inspect ' + visitor.name });
      assert.equal(await marker.evaluate(el => el === document.activeElement), true);
      await marker.getByText(visitor.name, { exact: true }).waitFor();
      await view.screenshot({ path: resolve(captures, location + '-' + device + '.png') });
      if (device === 'mobile') await marker.tap();
      else await view.keyboard.press('Enter');
      const panel = view.getByRole('dialog', { name: visitor.name });
      await panel.getByText('Preview identity').waitFor();
      await panel.getByText(visitor.appearance.hat).waitFor();
      await panel.getByText(visitor.eventId).waitFor();
      await view.screenshot({ path: resolve(captures, location + '-' + device + '-profile.png') });
      await view.reload();
      await panel.getByText(visitor.appearance.outfit).waitFor();
      await closeLandmark(view);
    }
  }
  await handset.close();
  assert.deepEqual(outside, []);
});
