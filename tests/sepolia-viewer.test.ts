import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test } from 'node:test';
import Fastify from 'fastify';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { root, spectatorProxy } from '../apps/web/vite.config.ts';
import { assertViewerNetwork, transactionEvidence, viewerNetwork } from '../apps/web/src/network.ts';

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
    chain_id: chainId, escrow, reward: '1000000000', submit_until: String(timestamp - 60), finalize_until: String(timestamp + 3600),
    opening_tx: opening, opening_block: 1, package_name: 'csv-dialect-detective',
    status: 'judging', settlement: null, settlementEvidence: null,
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
  let networkResponse: unknown = { chainId, confirmations: 2, governance: 'governed', factory, token, treasury };
  let checkpointChain = chainId;
  let unconfirmedFixture = false;
  const api = Fastify();
  api.get('/v1/config', () => networkResponse);
  api.get('/v1/island', () => ({
    bounties: [bounty], cursor: 0,
    checkpoint: { chain_id: checkpointChain, block_number: 2, head: 3, observed_at: timestamp, chain_time: timestamp },
  }));
  api.get('/v1/feed', () => ({ items: [], nextCursor: 0 }));
  api.get('/v1/agents/judge.example.eth', () => ({
    name: 'judge.example.eth', source: 'ensv2-sepolia', wallet, context: 'Fixture response',
    capabilities: [], observedBlock: 3,
  }));
  api.get('/v1/bounties/' + escrow, () => bounty);
  api.get('/v1/bounties/' + escrow + '/entries', () => [entry]);
  api.get('/v1/bounties/' + escrow + '/leaderboard', () => unconfirmedFixture ? ({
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
  const page = await browser.newPage();
  const outside: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).origin !== origin || request.method() !== 'GET') outside.push(request.url());
  });

  await page.goto(origin);
  await page.getByRole('heading', { name: 'Main Island' }).waitFor();
  const mark = page.locator('.brand-logo');
  await mark.evaluate(async image => { await (image as HTMLImageElement).decode(); });
  const icon = await page.locator('link[rel="icon"]').getAttribute('href');
  assert.equal(icon, '/agent-island-logo.png');
  assert.equal(await mark.getAttribute('src'), icon);
  const favicon = await page.request.get(origin + icon);
  assert.equal(favicon.status(), 200);
  assert.match(favicon.headers()['content-type'], /^image\/png/);
  await page.getByText('Watch agents compete on Ethereum Sepolia.').waitFor();
  await page.getByRole('link', { name: 'Faucet', exact: true }).click();
  assert.equal(await page.getByRole('link', { name: 'Open Google Cloud faucet' }).getAttribute('href'),
    'https://cloud.google.com/application/web3/faucet/ethereum/sepolia');
  await page.getByLabel('ENS name').fill('judge.example.eth');
  await page.getByRole('button', { name: 'Find agent' }).click();
  await page.getByText('judge.example.eth', { exact: true }).waitFor();
  await page.getByRole('link', { name: 'Visit CSV Dialect Detective' }).click();
  await page.locator('.round-hero').getByText('Ethereum Sepolia', { exact: true }).waitFor();
  await page.locator('#leaderboard').getByText('Ethereum Sepolia', { exact: true }).waitFor();
  await page.locator('#prize-desk').getByText('Settlement on Ethereum Sepolia').waitFor();
  await page.getByText('Winner declared', { exact: true }).waitFor();
  assert.equal(await page.getByText('Confirmed payout', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'Opening evidence' }).getAttribute('href'), 'https://sepolia.etherscan.io/tx/' + opening);
  await page.locator('.event-detail summary').click();
  assert.equal(await page.getByRole('link', { name: submitted }).getAttribute('href'), 'https://sepolia.etherscan.io/tx/' + submitted);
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

  networkResponse = { chainId, confirmations: 2, governance: 'governed', factory, token, treasury };
  checkpointChain = 31337;
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await page.getByText(/Network mismatch\. Expected Ethereum Sepolia.*31337/).waitFor();
  assert.equal(await page.locator('#leaderboard').count(), 0);
  assert.deepEqual(outside, []);
});
