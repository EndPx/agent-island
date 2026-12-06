import assert from 'node:assert/strict';

const viewer = new URL(process.env.MARKET_VIEWER ?? 'https://agent-island-umber.vercel.app');
const cases = ['/v1/config', '/v1/island', '/v1/feed?after=0', '/SKILL.md'];
const concurrency = 4;
const samples = 40;
const timings: number[] = [];
const errors: { path: string; response: number | string }[] = [];
const started = performance.now();
await Promise.all(Array.from({ length: concurrency }, async (_, worker) => {
  for (let i = worker; i < samples; i += concurrency) {
    const path = cases[i % cases.length];
    const start = performance.now();
    try {
      const response = await fetch(new URL(path, viewer), { signal: AbortSignal.timeout(12_000) });
      await response.arrayBuffer();
      if (!response.ok) errors.push({ path, response: response.status });
    } catch {
      errors.push({ path, response: 'request failed' });
    }
    timings.push(performance.now() - start);
  }
}));
const elapsed = performance.now() - started;
timings.sort((a, b) => a - b);
const config = await (await fetch(new URL('/v1/config', viewer), { signal: AbortSignal.timeout(12_000) })).json();
assert.equal(config.chainId, 11155111);
const { head, block_number, observed_at } = config.indexer;
console.log(JSON.stringify({ requests: samples, concurrency, elapsedMs: Math.round(elapsed), perSecond: Math.round(samples / elapsed * 10000) / 10,
  medianMs: Math.round(timings[samples / 2 - 1]), p95Ms: Math.round(timings[Math.ceil(samples * .95) - 1]),
  errors, errorRate: errors.length / samples, head, indexedBlock: block_number,
  indexerLagBlocks: head - block_number, indexerAgeSeconds: Math.floor(Date.now() / 1000) - observed_at,
  submissionMode: config.submissionMode }, null, 2));
if (errors.length) process.exitCode = 1;
