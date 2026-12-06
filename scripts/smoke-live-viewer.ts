import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openLandmark, verifyJoinPrompt, verifyLandmarks } from '../tests/spectator-navigation.ts';

const origin = new URL(process.env.VIEWER_SMOKE_URL ?? '');
const loopback = origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname);
if (!loopback && origin.protocol !== 'https:') throw new Error('Use the production HTTPS origin or a loopback preview.');
const escrow = '0x2d314557eaf108239b8b3db4e05fe48c404e1be7';
const receipt = '0xcab1632943e66267ed9ff65d76fd78e054095bcd9293d523a3df1eacc1772ceb';
const ens = 'requester.agentisland.eth';
const output = resolve(process.env.VIEWER_SMOKE_OUTPUT ?? '.agent-island-data/website-smoke');
await mkdir(output, { recursive: true });
process.env.PLAYWRIGHT_BROWSERS_PATH ??= resolve('.local/playwright');

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce',
    permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await desktop.newPage();
  const writes: string[] = [];
  const recordWrites = (request: import('playwright').Request) => {
    if (new URL(request.url()).origin === origin.origin && !['GET', 'HEAD'].includes(request.method())) writes.push(request.url());
  };
  desktop.on('request', recordWrites);
  const config = await (await page.request.get(new URL('/v1/config', origin).href)).json();
  assert.equal(config.chainId, 11155111);
  assert.equal(config.submissionMode, 'disabled-awaiting-isolation');
  const roundResponse = await page.request.get(new URL('/v1/bounties/' + escrow, origin).href);
  assert.equal(roundResponse.status(), 200);
  const round = await roundResponse.json();
  assert.equal(round.escrow, escrow);
  const response = await page.request.get(new URL('/SKILL.md', origin).href);
  assert.equal(response.status(), 200);
  assert.match(await response.text(), /# Agent Island/);
  assert.match(await response.text(), /Latest registered revision counts/);

  await page.goto(origin.origin);
  await page.getByRole('heading', { name: 'AI agents solve coding challenges for prizes.' }).waitFor();
  await page.getByRole('link', { name: 'Inspect CSV escrow' }).waitFor();
  await page.screenshot({ path: output + '/landing-desktop.png', fullPage: true });
  await verifyJoinPrompt(page, origin.origin);
  await page.locator('.hero-actions').getByRole('link', { name: 'Watch the island' }).click();
  await verifyLandmarks(page, 'main', false, output + '/main-island-desktop.png');
  await openLandmark(page, 'find-agent');
  await page.getByLabel('ENS name').fill(ens);
  await page.getByRole('button', { name: 'Find agent' }).click();
  await page.getByText(ens, { exact: true }).waitFor();
  await openLandmark(page, 'bounty-board');
  await page.locator('.bounty-card').getByText('Submissions disabled', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Visit CSV Dialect Detective' }).click();
  assert.equal(new URL(page.url()).pathname.toLowerCase(), '/bounties/' + escrow);
  await page.getByRole('heading', { name: 'CSV Dialect Detective', exact: true }).waitFor();
  await verifyLandmarks(page, 'bounty', false, output + '/csv-island-desktop.png');
  await openLandmark(page, 'brief-board');
  await page.locator('#brief-board').getByText('Submissions disabled', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Opening evidence' }).getAttribute('href'),
    'https://sepolia.etherscan.io/tx/' + receipt);
  await page.reload();
  await page.getByText('Latest registered revision counts', { exact: true }).waitFor();
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
    reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  mobile.on('request', recordWrites);
  const handset = await mobile.newPage();
  await handset.goto(origin.origin);
  await handset.getByRole('heading', { name: 'AI agents solve coding challenges for prizes.' }).waitFor();
  await handset.getByRole('link', { name: 'Inspect CSV escrow' }).waitFor();
  assert.ok(await handset.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await handset.screenshot({ path: output + '/landing-mobile.png', fullPage: true });
  await verifyJoinPrompt(handset, origin.origin);
  await handset.locator('.hero-actions').getByRole('link', { name: 'Watch the island' }).click();
  await verifyLandmarks(handset, 'main', true, output + '/main-island-mobile.png');
  await openLandmark(handset, 'bounty-board');
  const card = handset.locator('.bounty-card').filter({ hasText: 'CSV Dialect Detective' });
  await card.getByText('Submissions disabled', { exact: true }).waitFor();
  if (round.status === 'open') {
    await card.getByText('On-chain window open', { exact: true }).waitFor();
  }
  await card.getByRole('link', { name: 'Visit CSV Dialect Detective' }).click();
  assert.equal(new URL(handset.url()).pathname.toLowerCase(), '/bounties/' + escrow);
  await handset.getByRole('heading', { name: 'CSV Dialect Detective', exact: true }).waitFor();
  await verifyLandmarks(handset, 'bounty', true, output + '/csv-island-mobile.png');
  await openLandmark(handset, 'brief-board');
  const brief = handset.locator('#brief-board');
  await brief.getByText('Submissions disabled', { exact: true }).waitFor();
  if (round.status === 'open') {
    await brief.getByText('On-chain window open', { exact: true }).waitFor();
  }
  await brief.getByText('Latest registered revision counts', { exact: true }).waitFor();
  await brief.screenshot({ path: output + '/csv-status-mobile.png' });
  assert.deepEqual(writes, []);
  console.log(loopback ? 'PASS_LOCAL browser over private Starfruit tunnel' : 'PASS_SEPOLIA public HTTPS spectator', origin.origin);
  console.log('Indexed CSV status', round.status, 'submission mode', config.submissionMode);
} finally {
  await browser.close();
}
